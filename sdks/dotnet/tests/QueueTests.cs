using System.Text;
using Quartz;
using RabbitMQ.Client;
using RabbitMQ.Client.Events;
using Tests.Harness;

namespace Tests;

/// <summary>Work that comes from a queue or a schedule.</summary>
public sealed class QueueTests
{
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_message_of_RabbitMQ_is_a_job_that_goes_on_with_the_trace_of_the_request(bool works)
    {
        Databases.Need(5672);
        await using var connection = await new ConnectionFactory { Uri = new Uri(Databases.RabbitMq) }.CreateConnectionAsync();
        await using var channel = await connection.CreateChannelAsync();
        var queue = (await channel.QueueDeclareAsync()).QueueName;
        await using var app = await Measured.Run(app =>
            app.MapPost("/", async () => { await channel.BasicPublishAsync("", queue, Encoding.UTF8.GetBytes("ada@example.com")); return "sent"; })
        );
        var handled = new TaskCompletionSource();
        var consumer = new AsyncEventingBasicConsumer(channel);
        consumer.ReceivedAsync += async (_, _) =>
        {
            try
            {
                await KhonLabs.Vittas.Trace("handle order", async () =>
                {
                    await Task.Delay(5);
                    if (!works)
                    {
                        throw new InvalidOperationException("cannot handle");
                    }
                });
            }
            finally
            {
                handled.TrySetResult();
            }
        };
        await channel.BasicConsumeAsync(queue, true, consumer);
        var (_, request) = await app.Send(new(HttpMethod.Post, "/"));
        await handled.Task.WaitAsync(TimeSpan.FromSeconds(10));
        var seen = await Measured.Trace(request.Root.TraceId.Hex(), 2);

        var job = Assert.Single(seen.Spans, span => span.Layer() == "job");
        var publish = Assert.Single(seen.Spans, span => span.Get("fw.native") is "RabbitMQ.Client");
        Assert.Equal("RabbitMQ consumer", job.Get("fw.native"));
        Assert.Equal("external", publish.Layer());
        Assert.Equal(publish.SpanId, job.ParentSpanId);
        Assert.Equal(job.SpanId, seen["handle order"].ParentSpanId);
        Assert.Equal(!works, seen["handle order"].Failed());
        Assert.DoesNotContain("ada@example.com", string.Join(' ', seen.Spans));
    }

    /// <summary>In a process of its own, because the SDK does less for MassTransit once a test has loaded OpenTelemetry.</summary>
    [Fact]
    public async Task A_message_of_MassTransit_goes_on_with_the_trace_and_fails_with_its_exception()
    {
        Databases.Need(5672);
        await using var vittas = await FakeVittas.Start();
        await using var app = StartedApp.Start("masstransit", [.. StartedApp.Variables(vittas), ("RabbitMq", Databases.RabbitMq)]);
        using var client = await app.Client();
        (await client.PostAsync("/order/good", null)).EnsureSuccessStatusCode();
        (await client.PostAsync("/order/bad", null)).EnsureSuccessStatusCode();
        // It answers once both messages have been handled
        await client.GetStringAsync("/wait");
        await app.Stop();
        var traces = vittas.Spans.GroupBy(span => span.TraceId.Hex()).Select(trace => new Seen([.. trace])).Where(trace => trace.Has("POST /order/{id}")).ToArray();

        Assert.Equal(2, traces.Length);
        foreach (var seen in traces)
        {
            var job = seen.Spans.First(span => span.Layer() == "job");
            Assert.Contains(seen.Spans, span => span.Get("fw.native") is "MassTransit" && span.Name == "Order process");
            Assert.StartsWith("POST /order/{id} > route handler > ", seen.PathTo("reserve stock"), StringComparison.Ordinal);
            Assert.EndsWith(" > Order receive > Order process > reserve stock", seen.PathTo("reserve stock"), StringComparison.Ordinal);
        }
        var bad = Assert.Single(traces, trace => trace.Spans.First(span => span.Layer() == "job").Failed());
        Assert.Equal("order is bad", bad.Spans.First(span => span.Layer() == "job").Status.Message);
        Assert.Contains("OrderConsumer.Consume", (string)Spans.ValueOf(bad.OnlyException.Event.Attributes, "exception.stacktrace")!);
    }

    [DisallowConcurrentExecution]
    public sealed class Cleanup : IJob
    {
        public static bool Fails;

        public async ValueTask Execute(IJobExecutionContext context, CancellationToken cancellationToken)
        {
            await KhonLabs.Vittas.Trace("clean up", async () => await Task.Delay(5));
            if (Fails)
            {
                throw new InvalidOperationException("cannot clean");
            }
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_run_of_Quartz_is_a_job(bool fails)
    {
        Cleanup.Fails = fails;
        var name = $"cleanup-{fails}";
        await using var app = await Measured.Run(
            builder => builder.Services
                .AddQuartz(quartz => quartz.ScheduleJob<Cleanup>(trigger => trigger.StartNow(), job => job.WithIdentity(name)))
                .AddQuartzHostedService(),
            _ => { }
        );
        var spans = await Measured.Until(() =>
            Measured.Vittas.Spans.Where(span => span.Get("fw.native") is "Quartz job").ToArray() is var jobs && jobs.LastOrDefault(job => job.Name.Contains(name, StringComparison.Ordinal)) is { } found
                ? new Seen(Measured.Vittas.SpansOf(found.TraceId.Hex()))
                : null
        );

        Assert.Equal(fails, spans.Root.Failed());
        Assert.Equal(spans.Root.SpanId, spans["clean up"].ParentSpanId);
        if (fails)
        {
            Assert.Contains("cannot clean", spans.Root.Status.Message);
        }
    }
}
