using System.Diagnostics.Metrics;
using OpenTelemetry.Proto.Logs.V1;
using Tests.Harness;
using V = KhonLabs.Vittas;

namespace Tests;

public sealed class LogAndMetricTests
{
    private static readonly KhonLabs.VittasCounter Orders = V.Counter("orders.created", "{order}", "Orders");
    private static readonly KhonLabs.VittasHistogram Mail = V.Histogram("mail.duration", "ms");

    private static Task<(string Scope, LogRecord Line)> LineWith(string text) =>
        Until(() => Measured.Vittas.Lines.FirstOrDefault(line => line.Line.Body.StringValue.Contains(text, StringComparison.Ordinal)));

    private static async Task<(string, LogRecord)> Until(Func<(string, LogRecord)> look)
    {
        await Measured.Until(() => look().Item2);
        return look();
    }

    [Fact]
    public async Task A_line_of_the_log_belongs_to_the_step_that_wrote_it()
    {
        await using var app = await Measured.Run(app =>
            app.MapGet("/log", (ILogger<LogAndMetricTests> log) =>
            {
                log.LogWarning(new InvalidOperationException("inner"), "Order {OrderId} of {Email} has {Password}, all {Items}", 42, "ada", "hunter2", new[] { 1, 2 });
                log.LogDebug("too much detail 7b1");
                return "ok";
            })
        );
        var (_, seen) = await app.Get("/log");
        var (scope, line) = await LineWith("Order 42 of ada");

        Assert.Equal("Tests.LogAndMetricTests", scope);
        Assert.Equal(SeverityNumber.Warn, line.SeverityNumber);
        Assert.Equal(seen.Root.TraceId, line.TraceId);
        Assert.Equal(seen["route handler"].SpanId, line.SpanId);
        Assert.Equal(42L, Spans.ValueOf(line.Attributes, "OrderId"));
        Assert.Equal("[Redacted]", Spans.ValueOf(line.Attributes, "Password"));
        Assert.Equal("1, 2", Spans.ValueOf(line.Attributes, "Items"));
        Assert.Equal("System.InvalidOperationException", Spans.ValueOf(line.Attributes, "exception.type"));
        Assert.DoesNotContain(Measured.Vittas.Lines, each => each.Line.Body.StringValue.Contains("7b1", StringComparison.Ordinal));
    }

    [Fact]
    public async Task The_levels_of_the_app_also_hold_for_Vittas_and_can_be_set_for_it_alone()
    {
        await using var app = await Measured.Run(
            builder => builder.Configuration.AddInMemoryCollection([new("Logging:LogLevel:Shop", "Error"), new("Logging:Vittas:LogLevel:Mail", "Debug")]),
            app => app.MapGet("/log", (ILoggerFactory logs) =>
            {
                logs.CreateLogger("Shop").LogWarning("quiet 8c2");
                logs.CreateLogger("Shop").LogError("loud 8c2");
                logs.CreateLogger("Mail").LogDebug("detail 8c2");
            })
        );
        await app.Get("/log");
        await LineWith("detail 8c2");
        await LineWith("loud 8c2");

        Assert.DoesNotContain(Measured.Vittas.Lines, line => line.Line.Body.StringValue == "quiet 8c2");
    }

    [Fact]
    public async Task Broken_lines_do_not_reach_the_app()
    {
        await using var app = await Measured.Run(app =>
            app.MapGet("/log", (ILogger<LogAndMetricTests> log) =>
            {
                log.LogInformation("value is {Value} 9d3", new Unwritable());
                log.LogInformation("endless {Values} 9d3", Endless());
                log.LogInformation("{Self} 9d3 self", "x");
                return "ok";
            })
        );
        var (answer, _) = await app.Get("/log");

        Assert.True(answer.IsSuccessStatusCode);
        await LineWith("9d3 self");
    }

    private static IEnumerable<int> Endless()
    {
        for (var index = 0; index < 5_000; index++)
        {
            yield return index;
        }
    }

    private sealed class Unwritable
    {
        public override string ToString() => throw new NotSupportedException("no text");
    }

    private static OpenTelemetry.Proto.Metrics.V1.Metric Last(string name) => Measured.Vittas.Metrics.Last(metric => metric.Name == name);

    private static Task Flush() => Task.Factory.StartNew(V.Flush, TaskCreationOptions.LongRunning);

    [Fact]
    public async Task Metrics_of_the_app_add_up_over_many_threads()
    {
        await using var app = await Measured.Run(app => app.MapGet("/", () => { Orders.Add(2, ("country", "th")); Mail.Record(12.5); return "ok"; }));
        await Parallel.ForAsync(0, 200, async (_, _) => await app.Client.GetAsync("/"));
        Parallel.For(0, 10_000, _ => Orders.Add(1, ("country", "us")));
        Orders.Add(double.NaN);
        Orders.Add(-1);
        await Flush();

        var orders = Last("orders.created").Sum;
        Assert.True(orders.IsMonotonic);
        Assert.Equal(OpenTelemetry.Proto.Metrics.V1.AggregationTemporality.Cumulative, orders.AggregationTemporality);
        Assert.Equal(400, orders.DataPoints.Single(point => (string?)Spans.ValueOf(point.Attributes, "country") == "th").AsDouble);
        Assert.Equal(10_000, orders.DataPoints.Single(point => (string?)Spans.ValueOf(point.Attributes, "country") == "us").AsDouble);
        var mail = Last("mail.duration").ExponentialHistogram.DataPoints.Single();
        Assert.Equal(200UL, mail.Count);
        Assert.Equal(2_500, mail.Sum);
        Assert.Equal((12.5, 12.5), (mail.Min, mail.Max));
        // The bucket that all of them are in: base ^ index < value <= base ^ (index + 1)
        var bucket = mail.Positive.BucketCounts.ToList().FindIndex(count => count == 200) + mail.Positive.Offset;
        var width = Math.Pow(2, Math.Pow(2, -mail.Scale));
        Assert.InRange(12.5, Math.Pow(width, bucket), Math.Pow(width, bucket + 1));
    }

    [Fact]
    public async Task An_attribute_with_an_id_in_it_does_not_use_memory_without_end()
    {
        await using var app = await Measured.Run(_ => { });
        var counter = V.Counter("too.many");
        for (var id = 0; id < 5_000; id++)
        {
            counter.Add(1, ("user", id));
        }
        await Flush();

        var points = Last("too.many").Sum.DataPoints;
        Assert.InRange(points.Count, 1_000, 2_001);
        Assert.Equal(5_000, points.Sum(point => point.AsDouble));
        Assert.Contains(points, point => Spans.ValueOf(point.Attributes, "otel.metric.overflow") is true);
    }

    [Fact]
    public async Task The_process_says_how_it_is_doing()
    {
        await using var app = await Measured.Run(_ => { });
        V.Gauge("queue.length", () => 7);
        V.Gauge("broken.gauge", () => throw new InvalidOperationException("no value"));
        await Task.Delay(1_200);
        await Flush();

        Assert.Equal(7, Last("queue.length").Gauge.DataPoints.Single().AsDouble);
        Assert.InRange(Last("process.memory.usage").Gauge.DataPoints.Single().AsDouble, 10e6, 10e9);
        Assert.InRange(Last("process.cpu.utilization").Gauge.DataPoints.Single().AsDouble, 0, 1);
        Assert.InRange(Last("dotnet.thread_pool.thread.count").Gauge.DataPoints.Single().AsDouble, 1, 1_000);
        Assert.NotNull(Last("dotnet.thread_pool.queue.length"));
        Assert.True(Last("dotnet.gc.pause.time").Sum.IsMonotonic);
        Assert.DoesNotContain(Measured.Vittas.Metrics, metric => metric.Name == "broken.gauge");
    }

    [Fact]
    public async Task Pools_say_how_many_connections_are_in_use()
    {
        Databases.Need(5432);
        await using var app = await Measured.Run(_ => { });
        await using var source = Npgsql.NpgsqlDataSource.Create(Databases.Postgres + ";Application Name=pool-test");
        await using var one = await source.OpenConnectionAsync();
        await using var two = await source.OpenConnectionAsync();
        await Task.Delay(2_500);
        await Flush();

        var names = Measured.Vittas.Metrics.Select(metric => metric.Name).Distinct().Where(name => name.StartsWith("db.client", StringComparison.Ordinal)).ToArray();
        Assert.NotEmpty(names);
        Assert.Contains(Measured.Vittas.Metrics.Where(metric => names.Contains(metric.Name)).SelectMany(metric => metric.Gauge?.DataPoints ?? []), point => point.AsDouble > 0);
    }
}
