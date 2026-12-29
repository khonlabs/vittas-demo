using System.Diagnostics;
using System.Reflection;
using KhonLabs.VittasSdk.Core;
using KhonLabs.VittasSdk.Web;

namespace KhonLabs.VittasSdk.Services;

/// <summary>Stands in for a service of the app, and measures each of its methods.</summary>
/// <remarks>.NET makes a class from this one that has the interface of the service. It has to be public for that.</remarks>
[System.ComponentModel.EditorBrowsable(System.ComponentModel.EditorBrowsableState.Never)]
public class TracedService : DispatchProxy
{
    private object service = null!;

    internal static object Around(Type type, object service)
    {
        var stand = (TracedService)Create(type, typeof(TracedService));
        stand.service = service;
        return stand;
    }

    /// <inheritdoc/>
    [StackTraceHidden]
    protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
    {
        var method = targetMethod!;
        // Reading a property is no work of a service
        var step = method.IsSpecialName ? Step.None : Safely.Get(() => Step.Start(Describe(method)), Step.None);
        if (step == Step.None)
        {
            return Call(method, args);
        }
        Exception? early = null;
        var before = Place.Current;
        Place.Current = step;
        try
        {
            return Work.Follow(Call(method, args), method.ReturnType, thrown => step.End(thrown));
        }
        catch (Exception thrown)
        {
            early = thrown;
            throw;
        }
        finally
        {
            Place.Current = before;
            if (early != null)
            {
                Safely.Run(() => step.End(early));
            }
        }
    }

    [StackTraceHidden]
    private object? Call(MethodInfo method, object?[]? args) =>
        method.Invoke(service, BindingFlags.DoNotWrapExceptions, null, args, null);

    private StepOptions Describe(MethodInfo method)
    {
        var type = service.GetType();
        return new StepOptions($"{WebNames.NameOf(type)}.{method.Name}", Layer.Provider, "service").In(type.Namespace);
    }
}
