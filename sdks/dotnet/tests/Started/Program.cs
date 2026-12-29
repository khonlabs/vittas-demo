using KhonLabs;
using MassTransit;
using Started;

// The SDK runs once in a process, so whatever is about its start and its end needs an app that has one of its own
switch (args[0])
{
    case "web":
    {
        await using var app = Web(args);
        await app.RunAsync();
        break;
    }
    case "two":
    {
        await using var first = Web(args);
        await using var second = Web(args);
        await first.StartAsync();
        await second.StartAsync();
        await first.StopAsync();
        await second.WaitForShutdownAsync();
        break;
    }
    case "masstransit":
    {
        var builder = WebApplication.CreateBuilder(args);
        builder.Services.AddVittas();
        builder.Services.AddMassTransit(bus =>
        {
            bus.AddConsumer<OrderConsumer>();
            bus.UsingRabbitMq((context, rabbit) =>
            {
                rabbit.Host(new Uri(builder.Configuration["RabbitMq"]!));
                rabbit.ConfigureEndpoints(context);
            });
        });
        var app = builder.Build();
        app.MapPost("/order/{id}", (string id, IPublishEndpoint bus) => bus.Publish(new OrderPlaced(id)));
        app.MapGet("/wait", async () => { await OrderConsumer.Handled.WaitAsync(); await OrderConsumer.Handled.WaitAsync(); await Task.Delay(300); });
        await app.RunAsync();
        break;
    }
    case "worker":
    {
        var builder = Host.CreateApplicationBuilder(args);
        builder.Services.AddVittas();
        builder.Services.AddHostedService<Mailer>();
        await builder.Build().RunAsync();
        break;
    }
}

static WebApplication Web(string[] args)
{
    var builder = WebApplication.CreateBuilder(args);
    builder.Services.AddVittas();
    // As anyone may do by mistake, or a library for them
    builder.Services.AddVittas();
    var app = builder.Build();
    app.MapGet("/", () => "hello");
    app.MapGet("/crash", () => { new Thread(() => throw new InvalidOperationException("thread broke")).Start(); return "soon"; });
    app.MapGet("/exit", void () => Environment.Exit(3));
    app.MapGet("/stuck", async () =>
    {
        Vittas.Gauge("queue", () => { Thread.Sleep(Timeout.Infinite); return 1; });
        await Vittas.Trace("last work", () => Task.Delay(5));
        return "stuck";
    });
    app.MapGet("/work", async (int ms) => { await Vittas.Trace("look", () => Task.Delay(ms)); return "done"; });
    return app;
}

namespace Started
{
    internal sealed class Mailer(IHostApplicationLifetime life) : BackgroundService
    {
        protected override async Task ExecuteAsync(CancellationToken stoppingToken)
        {
            await Vittas.Job("send mail", () => Task.Delay(5, stoppingToken));
            life.StopApplication();
        }
    }

    public sealed record OrderPlaced(string Id);

    public sealed class OrderConsumer : IConsumer<OrderPlaced>
    {
        public static readonly SemaphoreSlim Handled = new(0);

        public async Task Consume(ConsumeContext<OrderPlaced> context)
        {
            await Vittas.Trace("reserve stock", () => Task.Delay(5));
            Handled.Release();
            if (context.Message.Id == "bad")
            {
                throw new InvalidOperationException("order is bad");
            }
        }
    }
}
