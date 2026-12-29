using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using Tests.Harness;

namespace Tests;

/// <summary>Requests that an app sends to other services.</summary>
public sealed class OutgoingTests
{
    /// <summary>Another service, which says what it got.</summary>
    private static async Task<App> Other() =>
        await Measured.Run(
            _ => { },
            app =>
            {
                app.MapGet("/stock/{id}", (HttpContext context) => context.Request.Headers.TraceParent.ToString());
                app.MapGet("/broken", () => Results.StatusCode(503));
                app.MapGet("/slow", async (CancellationToken stop) => await Task.Delay(5_000, stop));
                app.MapGet("/moved", () => Results.Redirect("/stock/1"));
            },
            withVittas: false
        );

    private static OpenTelemetry.Proto.Trace.V1.Span External(Seen seen, string path)
    {
        var step = Assert.Single(seen.Spans, span => span.Layer() == "external");
        Assert.Equal($"GET 127.0.0.1:{step.Get("server.port")}{path}", step.Name);
        return step;
    }

    private static async Task<App> Calling(App other, Action<HttpClient>? change = null) =>
        await Measured.Run(
            builder => builder.Services.AddHttpClient("other", client => { client.BaseAddress = other.Client.BaseAddress; change?.Invoke(client); }),
            app => app.MapGet("/call", async (IHttpClientFactory clients, string path) =>
            {
                try
                {
                    return await clients.CreateClient("other").GetStringAsync(path);
                }
                catch (HttpRequestException)
                {
                    return "no";
                }
            })
        );

    [Fact]
    public async Task A_request_to_another_service_is_a_step_and_carries_its_id()
    {
        await using var other = await Other();
        await using var app = await Calling(other);
        var (answer, seen) = await app.Get("/call?path=/stock/42?email=ada@example.com");

        var step = External(seen, "/stock/:id");
        Assert.Equal("external", step.Layer());
        Assert.Equal("HttpClient", step.Get("fw.native"));
        Assert.Equal(200L, step.Get("http.response.status_code"));
        Assert.DoesNotContain("ada@example.com", string.Join(' ', seen.Spans));
        Assert.Equal($"00-{step.TraceId.Hex()}-{step.SpanId.Hex()}-01", await answer.Content.ReadAsStringAsync());
        Assert.Equal($"GET /call > route handler > {step.Name}", seen.PathTo(step.Name));
    }

    [Fact]
    public async Task Another_service_that_says_no_is_a_failure_of_its_step_even_when_the_app_goes_on()
    {
        await using var other = await Other();
        await using var app = await Calling(other);
        var (_, seen) = await app.Get("/call?path=/broken");

        var step = External(seen, "/broken");
        Assert.True(step.Failed());
        Assert.Equal("503", step.Get("error.type"));
        Assert.Equal(503L, step.Get("http.response.status_code"));
        Assert.False(seen.Root.Failed());
    }

    [Fact]
    public async Task A_service_that_is_away_is_named()
    {
        await using var app = await Measured.Run(app =>
            app.MapGet("/call", async () => { using var client = new HttpClient(); return await client.GetStringAsync("http://127.0.0.1:1/stock"); })
        );
        var (_, seen) = await app.Get("/call");

        var (step, _) = seen.OnlyException;
        Assert.Equal("GET 127.0.0.1:1/stock", step.Name);
        Assert.StartsWith("Could not connect to 127.0.0.1:1", step.Status.Message);
        Assert.True(seen.Root.Failed());
    }

    [Fact]
    public async Task A_service_that_takes_too_long_is_a_failure()
    {
        await using var other = await Other();
        await using var app = await Measured.Run(app =>
            app.MapGet("/call", async () =>
            {
                using var client = new HttpClient { Timeout = TimeSpan.FromMilliseconds(200) };
                return await client.GetStringAsync(new Uri(other.Client.BaseAddress!, "/slow"));
            })
        );
        var (_, seen) = await app.Get("/call");

        var step = External(seen, "/slow");
        Assert.True(step.Failed());
        Assert.Contains("Timeout", step.Status.Message);
        Assert.InRange((step.EndTimeUnixNano - step.StartTimeUnixNano) / 1e6, 150, 3_000);
    }

    [Fact]
    public async Task A_request_that_the_app_stops_on_purpose_is_no_failure_of_the_request()
    {
        await using var other = await Other();
        await using var app = await Measured.Run(app =>
            app.MapGet("/call", async () =>
            {
                using var client = new HttpClient();
                using var stop = new CancellationTokenSource(100);
                try { await client.GetStringAsync(new Uri(other.Client.BaseAddress!, "/slow"), stop.Token); }
                catch (OperationCanceledException) { }
                return "went on";
            })
        );
        var (_, seen) = await app.Get("/call");

        Assert.False(External(seen, "/slow").Failed());
        Assert.False(seen.Root.Failed());
    }

    [Fact]
    public async Task A_job_starts_a_trace_that_the_other_service_goes_on_with()
    {
        await using var other = await Other();
        await using var app = await Calling(other);
        var name = $"job {Guid.NewGuid()}";
        var header = await KhonLabs.Vittas.Job(name, () => app.Client.GetStringAsync(new Uri(other.Client.BaseAddress!, "/stock/7")));
        var seen = await Measured.Trace(header[3..35]);

        Assert.Equal(name, seen.Root.Name);
        Assert.Equal(header[36..52], External(seen, "/stock/:id").SpanId.Hex());
    }

    [Fact]
    public async Task A_header_that_the_app_writes_itself_is_left_alone()
    {
        const string Own = "00-9af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
        await using var other = await Other();
        using var client = new HttpClient { BaseAddress = other.Client.BaseAddress };
        var got = await KhonLabs.Vittas.Job("own header", async () =>
        {
            var request = new HttpRequestMessage(HttpMethod.Get, "/stock/1");
            request.Headers.Add("traceparent", Own);
            return await (await client.SendAsync(request)).Content.ReadAsStringAsync();
        });

        Assert.Equal(Own, got);
    }

    [Fact]
    public async Task Outside_of_a_request_nothing_changes()
    {
        await using var other = await Other();
        await using var app = await Calling(other);
        using var client = new HttpClient { BaseAddress = other.Client.BaseAddress };

        Assert.Equal("", await client.GetStringAsync("/stock/1"));
    }
}
