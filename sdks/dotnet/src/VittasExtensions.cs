using KhonLabs;
using KhonLabs.VittasSdk.Core;
using KhonLabs.VittasSdk.Services;
using KhonLabs.VittasSdk.Web;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;

namespace Microsoft.Extensions.DependencyInjection;

/// <summary>Adds Vittas to an app.</summary>
public static class VittasExtensions
{
    /// <summary>
    /// Sends every request of the app to Vittas, with its steps, logs and metrics. Needs nothing else than the variables of
    /// the Connect page.
    /// </summary>
    /// <param name="services">Those of the app, such as <c>builder.Services</c>.</param>
    /// <param name="configure">Changes what is sent. It wins over <c>appsettings.json</c> and over variables.</param>
    public static IServiceCollection AddVittas(this IServiceCollection services, Action<VittasOptions>? configure = null)
    {
        ArgumentNullException.ThrowIfNull(services);
        var options = services.AddOptions<VittasOptions>();
        var isAdded = services.Any(service => service.ImplementationType == typeof(Startup));
        if (!isAdded)
        {
            // First, because what comes later wins
            options.BindConfiguration("Vittas");
        }
        if (configure != null)
        {
            options.Configure(configure);
        }
        if (isAdded)
        {
            return services;
        }
        // Before everything else, so that nothing that the app does while it starts is missed
        services.Insert(0, ServiceDescriptor.Singleton<IHostedService, Startup>());
        services.Insert(0, ServiceDescriptor.Singleton<IStartupFilter, PipelineSteps>());
        services.Configure<HubOptions>(hubs => hubs.AddFilter<HubSteps>());
        services.TryAddSingleton<HubSteps>();
        ArgumentLog.Allow(services);
        return services;
    }

    /// <summary>
    /// Makes a step of each method of a service. Call it after the service was added.
    /// </summary>
    /// <typeparam name="TService">
    /// An interface. Whoever asks for it gets an object that has this interface and calls the service.
    /// </typeparam>
    public static IServiceCollection TraceWithVittas<TService>(this IServiceCollection services)
        where TService : class
    {
        ArgumentNullException.ThrowIfNull(services);
        var type = typeof(TService);
        var index = services.ToList().FindLastIndex(service => service.ServiceType == type && !service.IsKeyedService);
        var problem =
            !type.IsInterface ? "it is no interface"
            : index < 0 ? "it was not added yet. Call TraceWithVittas after it was"
            : typeof(IDisposable).IsAssignableFrom(type) || typeof(IAsyncDisposable).IsAssignableFrom(type)
                ? "it can be disposed, and would be twice"
            : null;
        if (problem != null)
        {
            Safely.Warn($"The methods of {WebNames.NameOf(type)} will be no steps, because {problem}");
            return services;
        }
        var service = services[index];
        // The container still makes the service itself, and disposes it
        var key = new object();
        services.Add(
            service switch
            {
                { ImplementationInstance: { } instance } => new ServiceDescriptor(type, key, instance),
                { ImplementationFactory: { } make } => new ServiceDescriptor(type, key, (all, _) => make(all), service.Lifetime),
                _ => new ServiceDescriptor(type, key, service.ImplementationType!, service.Lifetime),
            }
        );
        services[index] = new ServiceDescriptor(
            type,
            all => TracedService.Around(type, all.GetRequiredKeyedService<TService>(key)),
            service.Lifetime
        );
        return services;
    }
}
