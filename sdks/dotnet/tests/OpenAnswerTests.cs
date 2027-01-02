using System.Buffers;
using System.Diagnostics;
using System.Net;
using System.Net.ServerSentEvents;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using KhonLabs.VittasSdk.Core;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using Tests.Harness;

namespace Tests;

/// <summary>Answers that go on until someone ends them, seen by a real caller that stays.</summary>
public sealed class OpenAnswerTests
{
    /// <summary>How long the app takes until the first part, and then until the end.</summary>
    private const int PartMs = 300;

    /// <summary>The app and its caller start their clocks at different moments, and the machine can be busy.</summary>
    private const int ToleranceMs = PartMs / 2;

    private sealed record Example(
        string Name,
        string Method,
        int? StatusCode,
        string? ContentType,
        double? HeadersMs,
        double? FirstPartMs,
        double EndMs,
        double? AnsweredMs
    );

    private sealed record Examples(string?[] OpenEndedTypes, string?[] OtherTypes, Example[] Answers);

    [Fact]
    public void It_is_known_when_each_example_of_an_open_answer_began()
    {
        var examples = JsonSerializer.Deserialize<Examples>(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "open-ended.json")), JsonSerializerOptions.Web)!;

        Assert.NotEmpty(examples.Answers);
        Assert.All(examples.OpenEndedTypes, type => Assert.True(OpenEnded.Is(type)));
        Assert.All(examples.OtherTypes, type => Assert.False(OpenEnded.Is(type)));
        Assert.All(
            examples.Answers,
            each =>
                Assert.Equal(
                    each.AnsweredMs,
                    OpenEnded.AnsweredMs(each.Method, each.StatusCode, each.ContentType, each.HeadersMs, each.FirstPartMs, each.EndMs)
                )
        );
    }

    private static void Use(WebApplication app)
    {
        app.UseWebSockets();
        app.MapMethods("/events", ["GET", "POST"], async (HttpContext context, ILogger<OpenAnswerTests> log) =>
        {
            context.Response.ContentType = "text/event-stream";
            await context.Response.Body.FlushAsync();
            await Task.Delay(PartMs);
            await context.Response.WriteAsync("data: 1\n\n");
            await Task.Delay(PartMs);
            log.LogWarning("looked up the second part");
            await context.Response.WriteAsync("data: 2\n\n");
        });
        app.MapMethods("/results", ["GET", "POST"], () => TypedResults.ServerSentEvents(Events()));
        // The app has started the answer, which Kestrel holds back until there is more
        app.MapGet("/started", async (HttpContext context) =>
        {
            context.Response.ContentType = "text/event-stream";
            await context.Response.StartAsync();
            await Task.Delay(PartMs);
            await context.Response.WriteAsync("data: 1\n\n");
            await Task.Delay(PartMs);
        });
        app.MapPost("/held", async (HttpContext context) =>
        {
            context.Response.ContentType = "application/x-ndjson";
            context.Response.BodyWriter.Write("{}\n"u8);
            await Task.Delay(PartMs);
            await context.Response.BodyWriter.FlushAsync();
            await Task.Delay(PartMs);
        });
        app.MapGet("/late", async (HttpContext context) =>
        {
            context.Response.ContentType = "text/event-stream";
            context.Response.OnStarting(() => Task.Delay(PartMs));
            await context.Response.WriteAsync("data: 1\n\n");
            await Task.Delay(PartMs);
        });
        app.MapGet("/silence", async (HttpContext context) =>
        {
            context.Response.ContentType = "text/event-stream";
            await context.Response.Body.FlushAsync();
            await Task.Delay(Timeout.Infinite, context.RequestAborted);
        });
        app.MapGet("/export", async (HttpContext context) =>
        {
            context.Response.ContentType = "text/csv";
            await context.Response.WriteAsync("a\n");
            await Task.Delay(20);
            await context.Response.WriteAsync("b\n");
        });
        app.MapPost("/order", () => new { id = 1 });
        app.Map("/chat", async context =>
        {
            using var socket = await context.WebSockets.AcceptWebSocketAsync();
            var buffer = new byte[100];
            while (await socket.ReceiveAsync(buffer, default) is { MessageType: not WebSocketMessageType.Close } got)
            {
                var text = Encoding.UTF8.GetString(buffer, 0, got.Count);
                await KhonLabs.Vittas.Trace($"say {text}", async () =>
                {
                    await Task.Delay(5);
                    if (text == "nothing")
                    {
                        throw new InvalidOperationException("nothing to say");
                    }
                }).ContinueWith(_ => { }, TaskScheduler.Default);
                await socket.SendAsync(buffer.AsMemory(0, got.Count), WebSocketMessageType.Text, true, default);
                if (text == "break")
                {
                    throw new InvalidOperationException("the chat broke");
                }
            }
            await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, null, default);
        });
    }

    private static async IAsyncEnumerable<SseItem<string>> Events()
    {
        await Task.Delay(PartMs);
        yield return new("1");
        await Task.Delay(PartMs);
        yield return new("2");
    }

    private static Task<App> Run(HttpProtocols protocols = HttpProtocols.Http1) =>
        Measured.Run(
            builder => builder.WebHost.ConfigureKestrel(kestrel => kestrel.ConfigureEndpointDefaults(each => each.Protocols = protocols)),
            Use
        );

    /// <summary>When each thing arrived at the caller, and what Vittas got.</summary>
    private sealed record Call(double HeadersMs, double? FirstPartMs, double EndMs, Seen Seen)
    {
        public double AnsweredMs => (double)Seen.Root.Get("fw.answered_ms")!;
        public double TookMs => Took(Seen);
    }

    private static double Took(Seen seen) => (seen.Root.EndTimeUnixNano - seen.Root.StartTimeUnixNano) / 1e6;

    private static async Task<Call> Send(App app, string method, string path, HttpProtocols protocols = HttpProtocols.Http1, int? leaveAfterMs = null)
    {
        var traceId = ActivityTraceId.CreateRandom().ToString();
        using var request = new HttpRequestMessage(new HttpMethod(method), path)
        {
            Version = protocols == HttpProtocols.Http2 ? HttpVersion.Version20 : HttpVersion.Version11,
            VersionPolicy = HttpVersionPolicy.RequestVersionExact,
        };
        request.Headers.TryAddWithoutValidation("traceparent", $"00-{traceId}-{ActivitySpanId.CreateRandom()}-01");
        using var leaves = new CancellationTokenSource();
        var since = Stopwatch.StartNew();
        if (leaveAfterMs is { } after)
        {
            leaves.CancelAfter(after);
        }
        double headers;
        double? firstPart = null;
        using (var answer = await app.Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, leaves.Token))
        {
            headers = since.Elapsed.TotalMilliseconds;
            try
            {
                await using var body = await answer.Content.ReadAsStreamAsync(leaves.Token);
                var buffer = new byte[1000];
                while (await body.ReadAsync(buffer, leaves.Token) > 0)
                {
                    firstPart ??= since.Elapsed.TotalMilliseconds;
                }
            }
            catch (OperationCanceledException) { }
        }
        return new(headers, firstPart, since.Elapsed.TotalMilliseconds, await Measured.Trace(traceId));
    }

    private static void Near(double? expected, double ms) => Assert.InRange(ms, expected!.Value - ToleranceMs, expected.Value + ToleranceMs);

    [Theory]
    [InlineData("/events", HttpProtocols.Http1)]
    [InlineData("/events", HttpProtocols.Http2)]
    [InlineData("/results", HttpProtocols.Http1)]
    [InlineData("/started", HttpProtocols.Http1)]
    [InlineData("/started", HttpProtocols.Http2)]
    [InlineData("/late", HttpProtocols.Http1)]
    public async Task A_subscription_began_when_its_headers_went_out_and_lasts_until_its_end(string path, HttpProtocols protocols)
    {
        await using var app = await Run(protocols);
        var call = await Send(app, "GET", path, protocols);

        Near(call.HeadersMs, call.AnsweredMs);
        Near(call.EndMs, call.TookMs);
        Assert.InRange(call.AnsweredMs, 0, call.TookMs);
        Assert.Equal(200L, call.Seen.Root.Get("http.response.status_code"));
    }

    [Fact]
    public async Task The_headers_of_a_subscription_can_go_out_long_before_its_first_part()
    {
        await using var app = await Run();

        Assert.InRange((await Send(app, "GET", "/events")).AnsweredMs, 0, ToleranceMs);
    }

    [Theory]
    [InlineData("/events", HttpProtocols.Http1)]
    [InlineData("/events", HttpProtocols.Http2)]
    [InlineData("/results", HttpProtocols.Http1)]
    [InlineData("/held", HttpProtocols.Http1)]
    public async Task An_answer_to_a_POST_began_with_its_first_part(string path, HttpProtocols protocols)
    {
        await using var app = await Run(protocols);
        var call = await Send(app, "POST", path, protocols);

        Near(call.FirstPartMs, call.AnsweredMs);
        Near(call.EndMs, call.TookMs);
    }

    [Fact]
    public async Task What_the_app_does_for_a_later_part_belongs_to_the_request()
    {
        await using var app = await Run();
        var call = await Send(app, "POST", "/events");

        await Measured.Until(() => Measured.Vittas.Lines.FirstOrDefault(each =>
            each.Line.Body.StringValue == "looked up the second part" && each.Line.TraceId.Equals(call.Seen.Root.TraceId)).Line);
    }

    [Fact]
    public async Task A_caller_that_leaves_a_subscription_ends_it_and_that_is_no_failure()
    {
        await using var app = await Run();
        var call = await Send(app, "GET", "/silence", leaveAfterMs: PartMs);

        Assert.False(call.Seen.Root.Failed());
        Near(call.HeadersMs, call.AnsweredMs);
        Near(call.EndMs, call.TookMs);
    }

    [Theory]
    [InlineData("GET", "/export")]
    [InlineData("POST", "/order")]
    public async Task An_ordinary_answer_does_not_say_when_it_began(string method, string path)
    {
        await using var app = await Run();
        var call = await Send(app, method, path);

        Assert.Equal(200L, call.Seen.Root.Get("http.response.status_code"));
        Assert.Null(call.Seen.Root.Get("fw.answered_ms"));
    }

    /// <summary>Opens a WebSocket, and gives the trace that its request has.</summary>
    private static async Task<(ClientWebSocket Socket, string TraceId)> Chat(App app, HttpProtocols protocols = HttpProtocols.Http1)
    {
        var traceId = ActivityTraceId.CreateRandom().ToString();
        var socket = new ClientWebSocket();
        socket.Options.SetRequestHeader("traceparent", $"00-{traceId}-{ActivitySpanId.CreateRandom()}-01");
        if (protocols == HttpProtocols.Http2)
        {
            socket.Options.HttpVersion = HttpVersion.Version20;
            socket.Options.HttpVersionPolicy = HttpVersionPolicy.RequestVersionExact;
        }
        await socket.ConnectAsync(
            new UriBuilder(new Uri(app.Client.BaseAddress!, "chat")) { Scheme = "ws" }.Uri,
            new HttpMessageInvoker(new SocketsHttpHandler()),
            default
        );
        return (socket, traceId);
    }

    private static async Task Say(ClientWebSocket socket, string text)
    {
        await socket.SendAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text, true, default);
        await socket.ReceiveAsync(new byte[100], default);
    }

    [Theory]
    [InlineData(HttpProtocols.Http1, 101)]
    [InlineData(HttpProtocols.Http2, 200)]
    public async Task A_WebSocket_began_when_it_was_accepted_and_lasts_until_it_is_closed(HttpProtocols protocols, long status)
    {
        await using var app = await Run(protocols);
        var (socket, traceId) = await Chat(app, protocols);
        using (socket)
        {
            await Task.Delay(PartMs);
            await Say(socket, "hello");
            await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, null, default);
        }
        var seen = await Measured.Trace(traceId);

        Assert.Equal(status, seen.Root.Get("http.response.status_code"));
        Assert.Null(seen.Root.Get("http.response.body.size"));
        Assert.EndsWith(" /chat", seen.Root.Name, StringComparison.Ordinal);
        Assert.False(seen.Root.Failed());
        Assert.InRange((double)seen.Root.Get("fw.answered_ms")!, 0, ToleranceMs);
        Assert.InRange(Took(seen), PartMs, 10_000);
        Assert.Single(Measured.Vittas.SpansOf(traceId), span => span.Name == "say hello");
    }

    [Fact]
    public async Task What_fails_on_a_WebSocket_shows_while_it_is_still_open()
    {
        await using var app = await Run();
        var (socket, traceId) = await Chat(app);
        using (socket)
        {
            await Say(socket, "nothing");
            var failed = await Measured.Until(() => Measured.Vittas.SpansOf(traceId).FirstOrDefault(span => span.Name == "say nothing"));

            Assert.True(failed.Failed());
            Assert.Equal("nothing to say", failed.Status.Message);
            Assert.DoesNotContain(Measured.Vittas.SpansOf(traceId), span => span.Layer() == "request");
        }
    }

    [Fact]
    public async Task A_caller_that_is_gone_without_closing_its_WebSocket_is_no_failure()
    {
        await using var app = await Run();
        var (socket, traceId) = await Chat(app);
        await Say(socket, "hello");
        socket.Abort();

        Assert.False((await Measured.Trace(traceId)).Root.Failed());
    }

    [Fact]
    public async Task A_caller_that_is_gone_is_no_failure_when_the_server_only_tells_later()
    {
        await using var app = await Measured.Run(
            builder => builder.WebHost.ConfigureKestrel(kestrel => kestrel.ConfigureEndpointDefaults(each => each.Use(next => connection =>
            {
                connection.ConnectionClosed = CancellationToken.None;
                return next(connection);
            }))),
            app =>
            {
                app.UseWebSockets();
                app.Map("/chat", async context =>
                {
                    var socket = await context.WebSockets.AcceptWebSocketAsync();
                    var buffer = new byte[100];
                    while (true)
                    {
                        var got = await socket.ReceiveAsync(buffer, default);
                        await socket.SendAsync(buffer.AsMemory(0, got.Count), WebSocketMessageType.Text, true, default);
                    }
                });
            }
        );
        var (socket, traceId) = await Chat(app);
        await Say(socket, "hello");
        socket.Abort();

        Assert.False((await Measured.Trace(traceId)).Root.Failed());
    }

    [Fact]
    public async Task An_app_that_breaks_a_WebSocket_has_failed()
    {
        await using var app = await Run();
        var (socket, traceId) = await Chat(app);
        using (socket)
        {
            await Say(socket, "break");
            var seen = await Measured.Trace(traceId);

            Assert.True(seen.Root.Failed());
            Assert.Equal(101L, seen.Root.Get("http.response.status_code"));
            Assert.Equal("the chat broke", seen.Root.Status.Message);
        }
    }
}
