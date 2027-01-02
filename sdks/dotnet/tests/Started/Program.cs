using KhonLabs;
using MassTransit;
using OpenTelemetry.Trace;
using RabbitMQ.Client;
using RabbitMQ.Client.Events;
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
    case "opentelemetry":
    {
        await using var app = Web(args, WithOpenTelemetry);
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
    case "rabbitmq":
    {
        await using var connection = await new ConnectionFactory { Uri = new Uri(Environment.GetEnvironmentVariable("RabbitMq")!) }.CreateConnectionAsync();
        await using var channel = await connection.CreateChannelAsync();
        var queue = (await channel.QueueDeclareAsync()).QueueName;
        await using var app = Web(args);
        // Each message asks for the next one, as in an order that is packed after it was paid
        Task Send(int left) => channel.BasicPublishAsync("", queue, new[] { (byte)left }).AsTask();
        var consumer = new AsyncEventingBasicConsumer(channel);
        consumer.ReceivedAsync += async (_, message) =>
        {
            if (message.Body.Span[0] is > 0 and var left)
            {
                await Vittas.Job("own job", () => Send(left - 1));
            }
        };
        app.MapGet("/send", () => Send(3));
        await app.StartAsync();
        await channel.BasicConsumeAsync(queue, true, consumer);
        await app.WaitForShutdownAsync();
        break;
    }
    case "old":
    {
        // How apps started before .NET 6, which some still do
#pragma warning disable ASPDEPR004, ASPDEPR008
        using var host = new WebHostBuilder()
            .UseKestrel()
            .UseConfiguration(new ConfigurationBuilder().AddEnvironmentVariables("ASPNETCORE_").AddEnvironmentVariables().Build())
            .ConfigureLogging(logging => logging.AddConsole())
            .ConfigureServices(services => services.AddVittas())
            .Configure(app => app.Run(context => context.Response.WriteAsync("hello")))
            .Build();
#pragma warning restore ASPDEPR004, ASPDEPR008
        await host.RunAsync();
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
    case "broken service":
    {
        var builder = Host.CreateApplicationBuilder(args);
        builder.Services.AddVittas();
        builder.Services.AddHostedService<Broken>();
        await builder.Build().RunAsync();
        break;
    }
    case "broken start":
    case "broken start that the app catches":
    {
        var builder = Host.CreateApplicationBuilder(args);
        builder.Services.AddVittas();
        builder.Services.AddHostedService<Unready>();
        try
        {
            await builder.Build().RunAsync();
        }
        catch (InvalidOperationException) when (args[0] != "broken start")
        {
            // As the template of Serilog does
        }
        break;
    }
}

// A method of its own, because .NET loads what a method needs when it first runs, and the other apps have no OpenTelemetry
static void WithOpenTelemetry(IServiceCollection services) =>
    services.AddOpenTelemetry().WithTracing(tracing =>
    {
        tracing.AddSource("Jobs");
        if (Environment.GetEnvironmentVariable("SAMPLED") is { } sampled)
        {
            tracing.AddAspNetCoreInstrumentation().SetSampler(new TraceIdRatioBasedSampler(int.Parse(sampled)));
        }
    });

static WebApplication Web(string[] args, Action<IServiceCollection>? more = null)
{
    var builder = WebApplication.CreateBuilder(args);
    builder.Services.AddVittas();
    more?.Invoke(builder.Services);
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
    app.MapGet("/flag", (HttpContext context) => $"{context.Request.Headers.TraceParent}");
    app.MapGet("/ask", async (string url) =>
    {
        using var client = new HttpClient();
        return await client.GetStringAsync(url);
    });
    app.MapGet("/job", async (string url) => await Vittas.Job("ask later", async () =>
    {
        using var client = new HttpClient();
        return $"{await client.GetStringAsync(url)} {Vittas.Headers()["traceparent"]}";
    }, new Dictionary<string, string> { ["traceparent"] = "00-9af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-00" }));
    app.MapGet("/tell", async (string url) =>
    {
        using var client = new HttpClient();
        return $"{await client.GetStringAsync(url)} {Vittas.Headers()["traceparent"]} {await Vittas.Job("ask alone", () => client.GetStringAsync(url))}";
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

    internal sealed class Broken : BackgroundService
    {
        protected override async Task ExecuteAsync(CancellationToken stoppingToken)
        {
            await Task.Delay(5, stoppingToken);
            throw new InvalidOperationException("the mail server is gone");
        }
    }

    internal sealed class Unready : IHostedService
    {
        public Task StartAsync(CancellationToken cancellationToken) => throw new InvalidOperationException("there is no mailbox");

        public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;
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
