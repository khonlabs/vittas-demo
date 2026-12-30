using System.Diagnostics;
using KhonLabs.VittasSdk.Send;
using Tests.Harness;
using SpanKind = OpenTelemetry.Proto.Trace.V1.Span.Types.SpanKind;

[assembly: AssemblyFixture(typeof(Measured))]
[assembly: Xunit.v3.Parallelization(Mode = Xunit.Sdk.ParallelMode.None)]

namespace Tests.Harness;

/// <summary>The SDK runs once in a process, so all tests share one Vittas that it sends to.</summary>
public sealed class Measured : IAsyncLifetime
{
    /// <summary>What an app declares is read once for the process, so every app has this one.</summary>
    public static readonly ActivitySource Declared = new("Declared.Work");

    public static FakeVittas Vittas { get; private set; } = null!;

    public async ValueTask InitializeAsync() => Vittas = await FakeVittas.Start();

    public ValueTask DisposeAsync() => Vittas.DisposeAsync();

    /// <summary>
    /// Every app has to be set up with this. The SDK takes its settings from the first one, and the tests run in any order.
    /// </summary>
    public static void Configure(KhonLabs.VittasOptions given)
    {
        given.Endpoint = Vittas.Address;
        given.ApiKey = FakeVittas.Key;
        given.Sources.Add(Declared.Name);
        given.Meters.Add("Declared.Meter");
    }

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
        // Every app has some log, and ASP.NET Core only gives requests a trace of their own when there is one
        builder.Logging.ClearProviders().AddProvider(new SilentLog());
        build(builder);
        if (withVittas)
        {
            builder.Services.AddVittas(given =>
            {
                Configure(given);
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
            if (look() is { } found)
            {
                return found;
            }
            Assert.True(since.Elapsed < TimeSpan.FromSeconds(10), "Vittas never got it");
            await Flush();
            await Task.Delay(5);
        }
    }

    /// <summary>A flush holds its thread, and the app and Vittas share the pool with the test. So one is enough for all.</summary>
    private static Task Flush()
    {
        lock (Flushing)
        {
            if (flush.IsCompleted)
            {
                flush = Task.Factory.StartNew(Sdk.Flush, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
            }
            return flush;
        }
    }

    private static readonly Lock Flushing = new();
    private static Task flush = Task.CompletedTask;

    /// <summary>A trace is complete once its first span is there, because that one ends last.</summary>
    public static Task<Seen> Trace(string traceId, int entries = 1) =>
        Until(() =>
        {
            var spans = Vittas.SpansOf(traceId);
            return spans.Count(span => span.Kind is SpanKind.Server or SpanKind.Consumer) >= entries ? new Seen(spans) : null;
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

    public Task Stop() => app.StopAsync();

    public async ValueTask DisposeAsync()
    {
        Client.Dispose();
        await app.DisposeAsync();
    }
}

public sealed class SilentLog : ILoggerProvider, ILogger
{
    public ILogger CreateLogger(string categoryName) => this;

    public IDisposable? BeginScope<TState>(TState state)
        where TState : notnull => null;

    public bool IsEnabled(LogLevel logLevel) => true;

    public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) { }

    public void Dispose() { }
}
