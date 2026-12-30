using System.Diagnostics;
using System.Diagnostics.CodeAnalysis;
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

    [RequiresDynamicCode("It makes a class while the app runs")]
    internal static object Around<[DynamicallyAccessedMembers(DynamicallyAccessedMemberTypes.All)] TService>(object service)
        where TService : class
    {
        object stand = Create<TService, TracedService>();
        ((TracedService)stand).service = service;
        return stand;
    }

    /// <inheritdoc/>
    [StackTraceHidden]
    protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
    {
        var method = targetMethod!;
        // Reading a property is no work of a service. A stream does its work after the method has returned, so a step of the
        // method would say that it took no time
        var step = method.IsSpecialName || IsStream(method.ReturnType) ? Step.None : Safely.Get(() => Step.Start(Describe(method)), Step.None);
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

    private static bool IsStream(Type result) =>
        result.IsGenericType && result.GetGenericTypeDefinition() == typeof(IAsyncEnumerable<>);

    /// <summary>What a method has that nobody can stand in for, or nothing.</summary>
    internal static string? ProblemOf([DynamicallyAccessedMembers(DynamicallyAccessedMemberTypes.All)] Type type)
    {
        foreach (var method in type.GetInterfaces().Append(type).SelectMany(MethodsOf))
        {
            if (method.ReturnType.IsByRef || method.GetParameters().Select(each => each.ParameterType).Append(method.ReturnType).Any(IsOnStack))
            {
                return $"{method.Name} takes or gives something that has to stay on the stack, such as a Span";
            }
        }
        return null;
    }

    [UnconditionalSuppressMessage("Trimming", "IL2070", Justification = "The app keeps every member of the service")]
    private static MethodInfo[] MethodsOf(Type type) => type.GetMethods(BindingFlags.Instance | BindingFlags.Public);

    private static bool IsOnStack(Type type) => type.IsByRefLike || type.IsByRef && type.GetElementType()!.IsByRefLike;

    [StackTraceHidden]
    private object? Call(MethodInfo method, object?[]? args) =>
        method.Invoke(service, BindingFlags.DoNotWrapExceptions, null, args, null);

    private StepOptions Describe(MethodInfo method)
    {
        var type = service.GetType();
        // One that is called in a loop would fill the request with steps that say nothing
        return new StepOptions($"{WebNames.NameOf(type)}.{method.Name}", Layer.Provider, "service").In(type.Namespace).Lazy();
    }
}
