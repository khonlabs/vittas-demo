using System.Runtime.CompilerServices;
using Microsoft.Extensions.DependencyInjection;

namespace KhonLabs.VittasSdk.Services;

/// <summary>Puts something around a service that an app has added.</summary>
internal static class Around
{
    /// <summary>
    /// The container finds services that need each other in a circle, but it cannot see through the function that puts
    /// something around one. Then they would make each other until the app hangs. Nobody goes in as often as this.
    /// </summary>
    private const int Circle = 50;

    [ThreadStatic]
    private static Dictionary<object, int>? making;

    private static readonly ConditionalWeakTable<ServiceDescriptor, object> Known = [];

    /// <summary>Says whether something is around this service already.</summary>
    public static bool Has(ServiceDescriptor service) => Known.TryGetValue(service, out _);

    /// <summary>The container still makes the service itself, and disposes it.</summary>
    public static void Replace(IServiceCollection services, ServiceDescriptor service, Func<object, object> wrap)
    {
        var type = service.ServiceType;
        var key = new object();
        var around = new ServiceDescriptor(
            type,
            // A function of the app can say that there is none by giving nothing
            all => Make((IKeyedServiceProvider)all, type, key) is { } made ? wrap(made) : null!,
            service.Lifetime
        );
        Known.Add(around, key);
        services[services.IndexOf(service)] = around;
        services.Add(
            service switch
            {
                { ImplementationInstance: { } instance } => new ServiceDescriptor(type, key, instance),
                { ImplementationFactory: { } make } => new ServiceDescriptor(type, key, (all, _) => make(all), service.Lifetime),
                _ => new ServiceDescriptor(type, key, service.ImplementationType!, service.Lifetime),
            }
        );
    }

    private static object? Make(IKeyedServiceProvider all, Type type, object key)
    {
        making ??= [];
        var depth = making[key] = making.GetValueOrDefault(key) + 1;
        try
        {
            return depth > Circle
                // The same words that the container has for it
                ? throw new InvalidOperationException($"A circular dependency was detected for the service of type '{type}'.")
                : all.GetKeyedService(type, key);
        }
        finally
        {
            if (depth == 1)
            {
                making.Remove(key);
            }
            else
            {
                making[key] = depth - 1;
            }
        }
    }
}
