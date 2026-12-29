using System.Net;
using System.Buffers;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using Grpc.Core;
using Grpc.Net.Client;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using Microsoft.AspNetCore.SignalR;
using Microsoft.AspNetCore.SignalR.Client;
using Tests.Harness;
using Tests.Harness.Rpc;

namespace Tests;

/// <summary>Everything that is not one short answer to one request.</summary>
public sealed class ConnectionTests
{
    private const string TraceId = "3af7651916cd43dd8448eb211c80319c";

    [Fact]
    public async Task A_web_socket_is_a_short_request_and_what_comes_later_is_not_part_of_it()
    {
        await using var app = await Measured.Run(app =>
        {
            app.UseWebSockets();
            app.Map("/ws", async context =>
            {
                using var socket = await context.WebSockets.AcceptWebSocketAsync();
                var buffer = new byte[100];
                var got = await socket.ReceiveAsync(buffer, default);
                await KhonLabs.Vittas.Trace("too late", () => socket.SendAsync(buffer.AsMemory(0, got.Count), WebSocketMessageType.Text, true, default).AsTask());
                await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, null, default);
            });
        });
        using var client = new ClientWebSocket();
        client.Options.SetRequestHeader("traceparent", $"00-{TraceId}-b7ad6b7169203331-01");
        await client.ConnectAsync(new Uri(app.Client.BaseAddress!.ToString().Replace("http", "ws") + "ws"), default);
        await Task.Delay(300);
        // Vittas has it while the socket is still open
        var seen = await Measured.Trace(TraceId);
        await client.SendAsync(Encoding.UTF8.GetBytes("hello"), WebSocketMessageType.Text, true, default);
        var buffer = new byte[100];
        var echo = await client.ReceiveAsync(buffer, default);
        await client.CloseAsync(WebSocketCloseStatus.NormalClosure, null, default);

        Assert.Equal("hello", Encoding.UTF8.GetString(buffer, 0, echo.Count));
        Assert.Equal("GET /ws", seen.Root.Name);
        Assert.False(seen.Root.Failed());
        Assert.InRange((seen.Root.EndTimeUnixNano - seen.Root.StartTimeUnixNano) / 1e6, 0, 290);
        Assert.DoesNotContain(Measured.Vittas.SpansOf(TraceId), span => span.Name == "too late");
    }

    public sealed class Chat : Hub
    {
        public Task<string> Say(string text) => Task.FromResult($"you said {text}");

        public Task Break() => throw new InvalidOperationException("hub broke");
    }

    [Theory]
    [InlineData(Microsoft.AspNetCore.Http.Connections.HttpTransportType.WebSockets)]
    [InlineData(Microsoft.AspNetCore.Http.Connections.HttpTransportType.ServerSentEvents)]
    [InlineData(Microsoft.AspNetCore.Http.Connections.HttpTransportType.LongPolling)]
    public async Task Each_message_of_a_SignalR_hub_is_a_job(Microsoft.AspNetCore.Http.Connections.HttpTransportType transport)
    {
        await using var app = await Measured.Run(builder => builder.Services.AddSignalR(), app => app.MapHub<Chat>("/chat"));
        await using var hub = new HubConnectionBuilder().WithUrl(new Uri(app.Client.BaseAddress!, "/chat"), transport).Build();
        var before = Measured.Vittas.Spans.Count(span => span.Name == "ConnectionTests.Chat.Say");
        await hub.StartAsync();
        Assert.Equal("you said hi", await hub.InvokeAsync<string>("Say", "hi"));
        await Assert.ThrowsAsync<Microsoft.AspNetCore.SignalR.HubException>(() => hub.InvokeAsync("Break"));

        var said = await Measured.Until(() => Measured.Vittas.Spans.Where(span => span.Name == "ConnectionTests.Chat.Say").Skip(before).FirstOrDefault());
        Assert.Equal("job", said.Layer());
        Assert.Equal("SignalR hub method", said.Get("fw.native"));
        var broke = await Measured.Until(() => Measured.Vittas.Spans.LastOrDefault(span => span.Name == "ConnectionTests.Chat.Break"));
        Assert.True(broke.Failed());
        Assert.Equal("hub broke", broke.Status.Message);
    }

    public sealed class StockService : Stock.StockBase
    {
        public override Task<Amount> Get(Item request, ServerCallContext context) =>
            request.Id switch
            {
                "gone" => throw new RpcException(new Status(StatusCode.NotFound, "no such item")),
                "boom" => throw new InvalidOperationException("stock broke"),
                _ => Task.FromResult(new Amount { Left = 3 }),
            };

        public override async Task Watch(Item request, IServerStreamWriter<Amount> responseStream, ServerCallContext context)
        {
            for (var left = 0; left < 3; left++)
            {
                await responseStream.WriteAsync(new Amount { Left = left });
            }
        }
    }

    [Theory]
    [InlineData("tea", false)]
    [InlineData("gone", false)]
    [InlineData("boom", true)]
    public async Task A_call_of_gRPC_fails_by_its_own_status_and_not_by_the_one_of_HTTP(string id, bool hasFailed)
    {
        await using var app = await Measured.Run(
            builder =>
            {
                builder.WebHost.ConfigureKestrel(kestrel => kestrel.ConfigureEndpointDefaults(endpoint => endpoint.Protocols = HttpProtocols.Http2));
                builder.Services.AddGrpc();
            },
            app => app.MapGrpcService<StockService>()
        );
        using var channel = GrpcChannel.ForAddress(app.Client.BaseAddress!);
        var client = new Stock.StockClient(channel);
        var trace = System.Diagnostics.ActivityTraceId.CreateRandom().ToString();
        var headers = new Metadata { { "traceparent", $"00-{trace}-b7ad6b7169203331-01" } };
        try
        {
            Assert.Equal(3, (await client.GetAsync(new Item { Id = id }, headers)).Left);
        }
        catch (RpcException) { }
        var seen = await Measured.Trace(trace);

        Assert.Equal("POST /shop.Stock/Get", seen.Root.Name);
        Assert.Equal("/shop.Stock/Get", seen.Spans.Single(span => span.Layer() == "handler").Name);
        Assert.Equal(hasFailed, seen.Root.Failed());

        if (id == "tea")
        {
            using var call = client.Watch(new Item { Id = id });
            var all = new List<int>();
            await foreach (var amount in call.ResponseStream.ReadAllAsync())
            {
                all.Add(amount.Left);
            }
            Assert.Equal([0, 1, 2], all);
        }
    }

    [Fact]
    public async Task A_caller_that_does_not_wait_is_no_failure()
    {
        await using var app = await Measured.Run(app =>
            app.MapGet("/slow", async (HttpContext context) => { await Task.Delay(3_000, context.RequestAborted); return "late"; })
        );
        var request = new HttpRequestMessage(HttpMethod.Get, "/slow");
        request.Headers.Add("traceparent", $"00-4af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01");
        using var stop = new CancellationTokenSource(150);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => app.Client.SendAsync(request, stop.Token));
        var seen = await Measured.Trace("4af7651916cd43dd8448eb211c80319c");

        Assert.Null(seen.Root.Get("http.response.status_code"));
        Assert.DoesNotContain(seen.Spans, span => span.Failed());
    }

    [Fact]
    public async Task A_request_that_the_server_itself_refuses_does_not_break_anything()
    {
        await using var app = await Measured.Run(app => app.MapPost("/", async (HttpContext context) => { await context.Request.ReadFromJsonAsync<int[]>(); }));
        using var socket = new TcpClient();
        await socket.ConnectAsync("127.0.0.1", app.Client.BaseAddress!.Port);
        await socket.GetStream().WriteAsync("GET / HTTP/9.9\r\n\r\n"u8.ToArray());
        using var reader = new StreamReader(socket.GetStream());
        Assert.StartsWith("HTTP/1.1 505", await reader.ReadLineAsync());

        // Says that it sends more than it does
        using var broken = new TcpClient();
        await broken.ConnectAsync("127.0.0.1", app.Client.BaseAddress!.Port);
        await broken.GetStream().WriteAsync("POST / HTTP/1.1\r\nHost: x\r\ntraceparent: 00-5af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n[1,"u8.ToArray());
        await Task.Delay(100);
        broken.Close();
        var seen = await Measured.Trace("5af7651916cd43dd8448eb211c80319c");
        Assert.Equal("POST /", seen.Root.Name);
    }

    [Fact]
    public async Task The_size_of_an_answer_is_counted_however_the_app_writes_it()
    {
        await using var app = await Measured.Run(app =>
        {
            app.MapGet("/writer", async (HttpContext context) => { context.Response.BodyWriter.Write(new byte[1_000]); await context.Response.BodyWriter.FlushAsync(); await context.Response.Body.WriteAsync(new byte[500]); });
            app.MapGet("/file", (HttpContext context) => context.Response.SendFileAsync(typeof(ConnectionTests).Assembly.Location));
            app.MapGet("/sync", (HttpContext context) => { context.Features.Get<Microsoft.AspNetCore.Http.Features.IHttpBodyControlFeature>()!.AllowSynchronousIO = true; context.Response.Body.Write(new byte[7]); });
        });
        foreach (var path in (string[])["/writer", "/file", "/sync"])
        {
            var (answer, seen) = await app.Get(path);
            Assert.Equal((long)(await answer.Content.ReadAsByteArrayAsync()).Length, seen.Root.Get("http.response.body.size"));
        }
    }
}
