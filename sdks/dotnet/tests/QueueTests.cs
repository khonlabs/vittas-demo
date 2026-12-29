using System.Text;
using MassTransit;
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

    public sealed record OrderPlaced(string Id);

    public sealed class OrderConsumer : IConsumer<OrderPlaced>
    {
        public async Task Consume(ConsumeContext<OrderPlaced> context)
        {
            await KhonLabs.Vittas.Trace("reserve stock", () => Task.Delay(5));
            if (context.Message.Id == "bad")
            {
                throw new InvalidOperationException("order is bad");
            }
        }
    }

    [Theory]
    [InlineData("good")]
    [InlineData("bad")]
    public async Task A_message_of_MassTransit_goes_on_with_the_trace_and_fails_with_its_exception(string id)
    {
        Databases.Need(5672);
        await using var app = await Measured.Run(
            builder => builder.Services.AddMassTransit(bus =>
            {
                bus.AddConsumer<OrderConsumer>();
                bus.UsingRabbitMq((context, rabbit) => { rabbit.Host(new Uri(Databases.RabbitMq)); rabbit.ConfigureEndpoints(context, new DefaultEndpointNameFormatter($"vt-{Guid.NewGuid():N}-", false)); });
            }),
            app => app.MapPost("/", async (IPublishEndpoint bus) => { await bus.Publish(new OrderPlaced(id)); return "sent"; })
        );
        var (_, request) = await app.Send(new(HttpMethod.Post, "/"));
        var seen = await Measured.Until(() =>
            Measured.Vittas.SpansOf(request.Root.TraceId.Hex()) is var spans && spans.Any(span => span.Layer() == "job" && spans.Any(other => other.Name == "reserve stock") && spans.Any(other => other.Name.EndsWith(" receive", StringComparison.Ordinal))) ? new Seen(spans) : null
        );

        var job = seen.Spans.First(span => span.Layer() == "job");
        Assert.Contains(seen.Spans, span => span.Get("fw.native") is "MassTransit" && span.Name.EndsWith("-Order process", StringComparison.Ordinal));
        Assert.Equal(id == "bad", job.Failed());
        if (id == "bad")
        {
            Assert.Equal("order is bad", job.Status.Message);
            var stack = (string)Spans.ValueOf(seen.OnlyException.Event.Attributes, "exception.stacktrace")!;
            Assert.Contains("OrderConsumer.Consume", stack);
        }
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
