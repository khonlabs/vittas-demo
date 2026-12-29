using System.Diagnostics;
using System.Net.Sockets;
using System.Text;
using OpenTelemetry;
using OpenTelemetry.Trace;
using Tests.Harness;

namespace Tests;

/// <summary>An app that already uses OpenTelemetry must get from it what it got before.</summary>
public sealed class OpenTelemetryTests
{
    private static readonly ActivitySource Own = new("Own.Work");

    private static async Task<App> Run(List<Activity> exported, bool withVittas, Sampler sampler) =>
        await Measured.Run(
            builder => builder.Services.AddOpenTelemetry().WithTracing(tracing => tracing
                .SetSampler(sampler).AddSource("Own.Work").AddAspNetCoreInstrumentation().AddHttpClientInstrumentation()
                .AddProcessor(new SimpleActivityExportProcessor(new Collect(exported)))),
            app =>
            {
                app.MapGet("/", async (string next) =>
                {
                    using var work = Own.StartActivity("own work");
                    using var client = new HttpClient();
                    var other = await client.GetStringAsync(next);
                    if (Databases.IsThere(5432))
                    {
                        await using var connection = new Npgsql.NpgsqlConnection(Databases.Postgres);
                        await connection.OpenAsync();
                        await using var command = new Npgsql.NpgsqlCommand("SELECT 1", connection);
                        await command.ExecuteScalarAsync();
                    }
                    return $"{Activity.Current?.OperationName} {Activity.Current?.Recorded} {other[..35]}{other[52..]}";
                });
                app.MapGet("/other", (HttpContext context) => context.Request.Headers.TraceParent.ToString());
            },
            withVittas
        );

    private sealed class Collect(List<Activity> exported) : BaseExporter<Activity>
    {
        public override ExportResult Export(in Batch<Activity> batch)
        {
            foreach (var activity in batch)
            {
                lock (exported)
                {
                    exported.Add(activity);
                }
            }
            return ExportResult.Success;
        }
    }

    private const string Trace = "6af7651916cd43dd8448eb211c80319c";

    private static string Describe(List<Activity> exported)
    {
        lock (exported)
        {
            // What the SDK itself sends must not show up in the traces of the app
            Assert.DoesNotContain(exported, activity =>
                activity.Kind == ActivityKind.Client
                && (activity.GetTagItem("url.full") as string)?.StartsWith(Measured.Vittas.Address, StringComparison.Ordinal) == true
            );
            return string.Join(
                '\n',
                exported
                    // Vittas and the apps of other tests run in this process too
                    .Where(activity => activity.TraceId.ToHexString() == Trace)
                    .Select(activity =>
                        $"{activity.Source.Name} {activity.DisplayName} {activity.Kind} {activity.Status} under {exported.FirstOrDefault(other => other.SpanId == activity.ParentSpanId)?.DisplayName}: "
                        + string.Join(' ', activity.TagObjects.Where(tag => tag.Key is not ("server.port" or "network.peer.port" or "url.full" or "url.query")).Select(tag => $"{tag.Key}={tag.Value}"))
                    )
                    .Order()
            );
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task The_traces_of_the_app_are_the_same_with_the_SDK(bool isSampled)
    {
        var results = new List<(string Answer, string Traces)>();
        foreach (var withVittas in (bool[])[false, true])
        {
            var exported = new List<Activity>();
            await using var app = await Run(exported, withVittas, isSampled ? new AlwaysOnSampler() : new AlwaysOffSampler());
            // Not with HttpClient, because OpenTelemetry of the app is in this process and changes its headers
            using var socket = new TcpClient();
            await socket.ConnectAsync("127.0.0.1", app.Client.BaseAddress!.Port);
            await socket.GetStream().WriteAsync(Encoding.ASCII.GetBytes(
                $"GET /?next={app.Client.BaseAddress}other HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\ntraceparent: 00-{Trace}-b7ad6b7169203331-00\r\n\r\n"
            ));
            var answer = (await new StreamReader(socket.GetStream()).ReadToEndAsync()).Split("\r\n\r\n")[1];
            await Task.Delay(100);
            results.Add((answer, Describe(exported)));
        }

        Assert.Equal(results[0].Answer, results[1].Answer);
        Assert.Equal(results[0].Traces, results[1].Traces);
        Assert.Equal(isSampled, results[0].Traces.Contains("own work"));
        // Vittas still has the whole request, which does not depend on what the app samples
        var seen = await Measured.Trace(Trace, 2);
        Assert.True(seen.Has("GET /"));
        Assert.True(seen.Has("GET /other"));
        Assert.Contains(seen.Spans, span => span.Layer() == "external");
    }

    [Fact]
    public async Task Activities_of_the_app_can_be_steps()
    {
        // The names are read once for the process, and `Measured` gives this one to every app
        await using var app = await Measured.Run(app =>
            app.MapGet("/", () =>
            {
                using var work = Measured.Declared.StartActivity("declared work");
                work?.SetStatus(ActivityStatusCode.Error, "did not work");
                return KhonLabs.Vittas.Trace("inside", () => work != null);
            })
        );
        var (answer, seen) = await app.Get("/");

        Assert.Equal("true", await answer.Content.ReadAsStringAsync());
        Assert.Equal("GET / > route handler > declared work > inside", seen.PathTo("inside"));
        Assert.Equal("did not work", seen["declared work"].Status.Message);
    }
}
