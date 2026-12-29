using System.Diagnostics.CodeAnalysis;
using System.Runtime.CompilerServices;
using KhonLabs;
using KhonLabs.VittasSdk.Core;
using KhonLabs.VittasSdk.GraphQL;
using KhonLabs.VittasSdk.Logs;
using KhonLabs.VittasSdk.Services;
using KhonLabs.VittasSdk.Web;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;

namespace Microsoft.Extensions.DependencyInjection;

/// <summary>Adds Vittas to an app.</summary>
public static class VittasExtensions
{
    /// <summary>
    /// Sends every request of the app to Vittas, with its steps, logs and metrics. Needs nothing else than the variables of
    /// the Connect page. Call it after the libraries that write the log of the app, such as Serilog, were added.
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
        services.Insert(0, ServiceDescriptor.Singleton<IHostedService>(all => all.GetRequiredService<Startup>()));
        services.AddSingleton<Startup>();
        services.Insert(0, ServiceDescriptor.Singleton<IStartupFilter, PipelineSteps>());
        // Also the first of the filters, so that one of the app that stops a call is seen
        services.Insert(
            0,
            ServiceDescriptor.Singleton<IConfigureOptions<HubOptions>>(
                new ConfigureOptions<HubOptions>(hubs => hubs.AddFilter<HubSteps>())
            )
        );
        services.TryAddSingleton<HubSteps>();
        FrameworkLog.Allow(services);
        LogsBeside.Join(services);
        Safely.Run(() => ListenToGraphQL(services));
        return services;
    }

    [UnconditionalSuppressMessage("Trimming", "IL2026", Justification = "Hot Chocolate itself does not work in a trimmed app")]
    private static void ListenToGraphQL(IServiceCollection services)
    {
        // An app that is compiled ahead of time cannot make classes while it runs
        if (RuntimeFeature.IsDynamicCodeSupported)
        {
            GraphQLEvents.Join(services);
        }
    }

    /// <summary>
    /// Makes a step of each method of a service. Call it after the service was added.
    /// </summary>
    /// <typeparam name="TService">
    /// An interface. Whoever asks for it gets an object that has this interface and calls the service.
    /// </typeparam>
    public static IServiceCollection TraceWithVittas<
        [DynamicallyAccessedMembers(DynamicallyAccessedMemberTypes.All)] TService
    >(this IServiceCollection services)
        where TService : class
    {
        ArgumentNullException.ThrowIfNull(services);
        var type = typeof(TService);
        var index = services.ToList().FindLastIndex(service => service.ServiceType == type && !service.IsKeyedService);
        var problem =
            !type.IsInterface ? "it is no interface"
            : index < 0 && type.IsGenericType && services.Any(service => service.ServiceType == type.GetGenericTypeDefinition())
                ? "it was added for all types at once. Add it for this one before"
            : index < 0 ? "it was not added yet. Call TraceWithVittas after it was"
            : typeof(IDisposable).IsAssignableFrom(type) || typeof(IAsyncDisposable).IsAssignableFrom(type)
                ? "it can be disposed, and would be twice"
            : TracedService.ProblemOf(type);
        if (problem != null)
        {
            Safely.Warn($"The methods of {WebNames.NameOf(type)} will be no steps, because {problem}");
            return services;
        }
        if (Around.Has(services[index]))
        {
            return services;
        }
        if (!RuntimeFeature.IsDynamicCodeSupported)
        {
            // The class that stands in for the service would be made while the app runs
            Safely.Warn(
                $"The methods of {WebNames.NameOf(type)} will be no steps, because this app is compiled ahead of time."
                    + " Use Vittas.Trace inside of them instead"
            );
            return services;
        }
        Around.Replace(services, services[index], TracedService.Around<TService>);
        return services;
    }
}
