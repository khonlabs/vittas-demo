using System.Diagnostics;
using KhonLabs.VittasSdk.Core;
using KhonLabs.VittasSdk.Libraries;
using KhonLabs.VittasSdk.Logs;
using KhonLabs.VittasSdk.Metrics;
using KhonLabs.VittasSdk.Send;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace KhonLabs.VittasSdk.Web;

/// <summary>Starts to measure right before the app starts, and sends the last data when it has stopped.</summary>
internal sealed class Startup(
    IServiceProvider services,
    IHostEnvironment environment,
    IConfiguration configuration,
    ILoggerFactory loggers
) : IHostedLifecycleService
{
    private const string Framework = "aspnet";

    /// <summary>The host says when it starts and stops, as every host but the older <c>WebHost</c> does.</summary>
    private bool isTold;

    private int hasBegun;

    /// <summary>
    /// Only the first time counts. The older <c>WebHost</c> does not know <see cref="StartingAsync"/>, and builds the
    /// pipeline before it starts any service.
    /// </summary>
    public void Begin()
    {
        if (Interlocked.Exchange(ref hasBegun, 1) != 0)
        {
            return;
        }
        try
        {
            Start();
        }
        catch (Exception mistake)
        {
            Safely.Warn($"Could not start. Your app keeps running without sending anything: {mistake.Message}");
        }
    }

    public Task StartingAsync(CancellationToken cancellationToken)
    {
        isTold = true;
        Begin();
        return Task.CompletedTask;
    }

    private void Start()
    {
        var options = services.GetRequiredService<IOptions<VittasOptions>>().Value;
        var file = DotEnv.Read(Path.Combine(environment.ContentRootPath, ".env"));
        var settings = new Settings(
            options,
            name => configuration[name] ?? Environment.GetEnvironmentVariable(name) ?? file.GetValueOrDefault(name)
        );
        WebNames.Declared = new Dictionary<string, string>(options.Layers);
        if (!Sdk.Start(Framework, settings, environment.ApplicationName, environment.EnvironmentName))
        {
            return;
        }
        if (services.GetService<DiagnosticListener>() is { } server)
        {
            RequestListener.ListenTo(server);
        }
        FrameworkLog.ListenTo(loggers);
        Listener.Start();
        ActivitySteps.Start(options.Sources);
        Uncaught.Watch();
        if (settings.SendsLogs)
        {
            // Not with the services, because an app that clears the providers of ASP.NET Core would clear this one too
            loggers.AddProvider(new LogProvider());
            if (loggers is LogsBeside beside)
            {
                beside.SendsLines = true;
            }
            else if (loggers is not LoggerFactory)
            {
                Safely.Warn(
                    $"The logs of this app may be missing, because {loggers.GetType().Name} was added later. Call AddVittas after it"
                );
            }
        }
        if (settings.SendsMetrics)
        {
            ProcessMetrics.Start();
            Pools.Start();
            Meters.Listen([.. options.Meters]);
        }
    }

    public Task StartAsync(CancellationToken cancellationToken)
    {
        Begin();
        return Task.CompletedTask;
    }

    public Task StartedAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    public Task StoppingAsync(CancellationToken cancellationToken)
    {
        Job.HostsStop(1);
        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken cancellationToken) => isTold ? Task.CompletedTask : Flush();

    /// <summary>By now every request and every job of the app is over.</summary>
    public Task StoppedAsync(CancellationToken cancellationToken)
    {
        Job.HostsStop(-1);
        return Flush();
    }

    /// <summary>
    /// On a thread of its own, because sending needs some of the pool. When many apps of a test stop at once, all of them
    /// would wait for each other.
    /// </summary>
    private static Task Flush() =>
        Task.Factory.StartNew(Sdk.Flush, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
}
