using System.Collections.Concurrent;
using System.IO.Compression;
using Google.Protobuf;
using OpenTelemetry.Proto.Collector.Logs.V1;
using OpenTelemetry.Proto.Collector.Metrics.V1;
using OpenTelemetry.Proto.Collector.Trace.V1;
using OpenTelemetry.Proto.Common.V1;
using OpenTelemetry.Proto.Logs.V1;
using OpenTelemetry.Proto.Metrics.V1;
using OpenTelemetry.Proto.Trace.V1;

namespace Tests.Harness;

/// <summary>Receives what the SDK sends, and reads it the way every receiver of OpenTelemetry does.</summary>
public sealed class FakeVittas : IAsyncDisposable
{
    public const string Key = "vt_test";

    private readonly WebApplication app;

    /// <summary>What it answers, for as long as someone wants it to.</summary>
    public Func<HttpContext, int> Answer { get; set; } = _ => 200;

    public ConcurrentQueue<(string Path, byte[] Body, string? Key)> Requests { get; } = [];
    private readonly ConcurrentDictionary<string, ConcurrentQueue<Span>> traces = [];

    public IEnumerable<Span> Spans => traces.Values.SelectMany(spans => spans);

    public Span[] SpansOf(string traceId) => traces.TryGetValue(traceId, out var spans) ? [.. spans] : [];
    public ConcurrentQueue<(string Scope, LogRecord Line)> Lines { get; } = [];
    public ConcurrentQueue<Metric> Metrics { get; } = [];
    public ConcurrentDictionary<string, string> Resource { get; } = [];

    private FakeVittas(WebApplication app) => this.app = app;

    public string Address => app.Urls.First();

    public static async Task<FakeVittas> Start(int port = 0)
    {
        var builder = WebApplication.CreateEmptyBuilder(new());
        builder.WebHost.UseKestrelCore().UseUrls($"http://127.0.0.1:{port}");
        var app = builder.Build();
        var vittas = new FakeVittas(app);
        app.Run(vittas.Receive);
        await app.StartAsync();
        return vittas;
    }

    private async Task Receive(HttpContext context)
    {
        var body = new MemoryStream();
        await context.Request.Body.CopyToAsync(body);
        var bytes = body.ToArray();
        var status = Answer(context);
        Requests.Enqueue((context.Request.Path, bytes, context.Request.Headers["x-vittas-key"]));
        context.Response.StatusCode = status;
        if (status == 200)
        {
            Read(context.Request.Path, Unpack(bytes));
        }
    }

    private static byte[] Unpack(byte[] bytes)
    {
        using var packed = new GZipStream(new MemoryStream(bytes), CompressionMode.Decompress);
        var plain = new MemoryStream();
        packed.CopyTo(plain);
        return plain.ToArray();
    }

    private void Read(string path, byte[] bytes)
    {
        switch (path)
        {
            case "/v1/traces":
                foreach (var all in Checked(ExportTraceServiceRequest.Parser, bytes).ResourceSpans)
                {
                    Remember(all.Resource.Attributes);
                    foreach (var span in all.ScopeSpans.SelectMany(scope => scope.Spans))
                    {
                        traces.GetOrAdd(span.TraceId.Hex(), _ => []).Enqueue(span);
                    }
                }
                break;
            case "/v1/logs":
                foreach (var scope in Checked(ExportLogsServiceRequest.Parser, bytes).ResourceLogs.SelectMany(all => all.ScopeLogs))
                {
                    foreach (var line in scope.LogRecords)
                    {
                        Lines.Enqueue((scope.Scope.Name, line));
                    }
                }
                break;
            case "/v1/metrics":
                foreach (
                    var metric in Checked(ExportMetricsServiceRequest.Parser, bytes)
                        .ResourceMetrics.SelectMany(all => all.ScopeMetrics)
                        .SelectMany(scope => scope.Metrics)
                )
                {
                    Metrics.Enqueue(metric);
                }
                break;
            default:
                throw new InvalidOperationException($"Nobody sends to {path}");
        }
    }

    /// <summary>A field with a wrong number would be read without an error, and end up among the unknown ones.</summary>
    private static T Checked<T>(MessageParser<T> parser, byte[] bytes)
        where T : IMessage<T>
    {
        var message = parser.ParseFrom(bytes);
        var known = parser.WithDiscardUnknownFields(true).ParseFrom(bytes);
        Assert.Equal(message.CalculateSize(), known.CalculateSize());
        return message;
    }

    private void Remember(IEnumerable<KeyValue> attributes)
    {
        foreach (var attribute in attributes)
        {
            Resource[attribute.Key] = attribute.Value.StringValue;
        }
    }

    public ValueTask DisposeAsync() => app.DisposeAsync();
}
