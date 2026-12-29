using Microsoft.Extensions.DependencyInjection;

namespace KhonLabs.VittasSdk.Services;

/// <summary>Puts something around a service that an app has added.</summary>
internal static class Around
{
    /// <summary>The container still makes the service itself, and disposes it.</summary>
    public static void Replace(IServiceCollection services, ServiceDescriptor service, Func<object, object> wrap)
    {
        var type = service.ServiceType;
        var key = new object();
        services[services.IndexOf(service)] = new ServiceDescriptor(
            type,
            all => wrap(all.GetRequiredKeyedService(type, key)),
            service.Lifetime
        );
        services.Add(
            service switch
            {
                { ImplementationInstance: { } instance } => new ServiceDescriptor(type, key, instance),
                { ImplementationFactory: { } make } => new ServiceDescriptor(type, key, (all, _) => make(all), service.Lifetime),
                _ => new ServiceDescriptor(type, key, service.ImplementationType!, service.Lifetime),
            }
        );
    }
}
