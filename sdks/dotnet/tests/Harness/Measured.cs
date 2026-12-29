using System.Diagnostics;
using KhonLabs.VittasSdk.Send;
using Vittas.Tests.Harness;

[assembly: AssemblyFixture(typeof(Measured))]
[assembly: Xunit.v3.Parallelization(Mode = Xunit.Sdk.ParallelMode.None)]

namespace Vittas.Tests.Harness;

/// <summary>The SDK runs once in a process, so all tests share one Vittas that it sends to.</summary>
public sealed class Measured : IAsyncLifetime
{
    public static FakeVittas Vittas { get; private set; } = null!;

    public async ValueTask InitializeAsync() => Vittas = await FakeVittas.Start();

    public ValueTask DisposeAsync() => Vittas.DisposeAsync();

    /// <summary>Starts an app that a user could have written, with a real server.</summary>
    public static async Task<App> Run(
        Action<WebApplicationBuilder> build,
        Action<WebApplication> use,
        bool withVittas = true,
        Action<KhonLabs.VittasOptions>? options = null
    )
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { ApplicationName = typeof(Measured).Assembly.GetName().Name, EnvironmentName = "Production" });
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Logging.ClearProviders();
        build(builder);
        if (withVittas)
        {
            builder.Services.AddVittas(given =>
            {
                given.Endpoint = Vittas.Address;
                given.ApiKey = FakeVittas.Key;
                options?.Invoke(given);
            });
        }
        var app = builder.Build();
        use(app);
        await app.StartAsync();
        return new App(app);
    }

    public static Task<App> Run(Action<WebApplication> use) => Run(_ => { }, use);

    /// <summary>Waits until Vittas has what comes before this.</summary>
    public static async Task<T> Until<T>(Func<T?> look)
        where T : class
    {
        var since = Stopwatch.StartNew();
        while (true)
        {
            Sdk.Flush();
            if (look() is { } found)
            {
                return found;
            }
            Assert.True(since.Elapsed < TimeSpan.FromSeconds(10), "Vittas never got it");
            await Task.Delay(20);
        }
    }

    /// <summary>A trace is complete once its first span is there, because that one ends last.</summary>
    public static Task<Seen> Trace(string traceId, int entries = 1) =>
        Until(() =>
        {
            var spans = Vittas.Spans.Where(span => span.TraceId.Hex() == traceId).ToArray();
            var ends = spans.Count(span => span.Kind is OpenTelemetry.Proto.Trace.V1.Span.Types.SpanKind.Server or OpenTelemetry.Proto.Trace.V1.Span.Types.SpanKind.Consumer);
            return ends >= entries ? new Seen(spans) : null;
        });
}

public sealed class App(WebApplication app) : IAsyncDisposable
{
    public HttpClient Client { get; } = new() { BaseAddress = new Uri(app.Urls.First()) };
    public IServiceProvider Services => app.Services;

    /// <summary>Sends a request as another service would, and gives what Vittas got about it.</summary>
    public async Task<(HttpResponseMessage Answer, Seen Seen)> Send(HttpRequestMessage request)
    {
        var traceId = ActivityTraceId.CreateRandom().ToString();
        request.Headers.TryAddWithoutValidation("traceparent", $"00-{traceId}-{ActivitySpanId.CreateRandom()}-01");
        var answer = await Client.SendAsync(request);
        await answer.Content.LoadIntoBufferAsync();
        return (answer, await Measured.Trace(traceId));
    }

    public Task<(HttpResponseMessage Answer, Seen Seen)> Get(string path) => Send(new(HttpMethod.Get, path));

    public Task<(HttpResponseMessage Answer, Seen Seen)> Post(string path, object body) =>
        Send(new(HttpMethod.Post, path) { Content = JsonContent.Create(body) });

    public async ValueTask DisposeAsync()
    {
        Client.Dispose();
        await app.DisposeAsync();
    }
}
