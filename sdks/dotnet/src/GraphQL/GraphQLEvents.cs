using System.Diagnostics.CodeAnalysis;
using System.Reflection;
using System.Reflection.Emit;
using KhonLabs.VittasSdk.Core;
using Microsoft.Extensions.DependencyInjection;

namespace KhonLabs.VittasSdk.GraphQL;

/// <summary>Lets Hot Chocolate tell what it does.</summary>
/// <remarks>
/// It tells whoever has a class made from its own <c>ExecutionDiagnosticEventListener</c>, and asks the services of the app
/// for them. The SDK cannot have such a class, because an app may have another version of it or none. So the class is made
/// while the app starts, and only passes on what it hears. An event that a version does not have is left out.
/// </remarks>
internal static class GraphQLEvents
{
    private const string Why = "It makes classes from those of Hot Chocolate while the app starts";
    private const string Execution = "HotChocolate.Execution.Instrumentation.ExecutionDiagnosticEventListener";
    private const string Batches = "GreenDonut.DataLoaderDiagnosticEventListener";

    /// <summary>What the SDK does with an event. It gets one argument, and gives what ends the work that began.</summary>
    private sealed record Event(string Name, Delegate Handler, bool IsAboutLast = false);

    private static readonly Event[] OfOperations =
    [
        new("ExecuteOperation", (Func<object, IDisposable>)OperationSteps.Execute),
        new("ExecuteSubscription", (Func<object, IDisposable>)OperationSteps.Subscribe),
        new("OnSubscriptionEvent", (Func<object, IDisposable>)OperationSteps.Receive),
        new("SubscriptionEventError", (Action<object>)OperationSteps.Fail, true),
        new("RequestError", (Action<object>)OperationSteps.Fail, true),
        new("ResolveFieldValue", (Func<object, IDisposable>)ResolverSteps.Start),
        new("ResolverError", (Action<object>)ResolverSteps.Fail, true),
    ];

    private static readonly Event[] OfBatches =
    [
        new("ExecuteBatch", (Func<object, IDisposable>)BatchSteps.Start),
        new("BatchError", (Action<object>)BatchSteps.Fail, true),
    ];

    /// <summary>
    /// The activities of Hot Chocolate, for an app that adds its instrumentation. They tell about the same work, and nothing
    /// about why it failed.
    /// </summary>
    private const string Source = "HotChocolate.Diagnostics";

    private static bool isHeard;

    /// <summary>Whether these activities would show the same steps twice.</summary>
    public static bool Covers(string source) => isHeard && source == Source;

    /// <summary>Before all others, because an error filter of the app may hide what went wrong.</summary>
    [RequiresDynamicCode(Why), RequiresUnreferencedCode(Why)]
    public static void Join(IServiceCollection services)
    {
        var made = new Lazy<ModuleBuilder>(() =>
            AssemblyBuilder
                .DefineDynamicAssembly(new AssemblyName("KhonLabs.Vittas.GraphQL"), AssemblyBuilderAccess.Run)
                .DefineDynamicModule("events")
        );
        // The first one is where version 16 and later have it
        if ((Find(Execution, "HotChocolate.Types") ?? Find(Execution, "HotChocolate.Execution")) is { } operations)
        {
            Safely.Run(() =>
            {
                Add(services, operations, Listen(made.Value, operations, OfOperations));
                isHeard = true;
            });
            Safely.Run(() =>
            {
                var error = operations.GetMethods().First(method => method.Name == "ResolverError").GetParameters()[^1].ParameterType;
                if ((error.Assembly.GetType("HotChocolate.Execution.IErrorFilter") ?? error.Assembly.GetType("HotChocolate.IErrorFilter")) is { } filter)
                {
                    services.Insert(0, new ServiceDescriptor(filter, Filter(made.Value, filter)));
                }
            });
        }
        if (Find(Batches, "GreenDonut") is { } batches)
        {
            Safely.Run(() => Add(services, batches, Listen(made.Value, batches, OfBatches)));
        }
    }

    [RequiresDynamicCode(Why), RequiresUnreferencedCode(Why)]
    private static Type? Find(string type, string library)
    {
        try
        {
            return Type.GetType($"{type}, {library}");
        }
        catch (Exception)
        {
            // A library that cannot be loaded is a problem of the app, if it uses it
            return null;
        }
    }

    [RequiresDynamicCode(Why), RequiresUnreferencedCode(Why)]
    private static void Add(IServiceCollection services, Type type, object listener) =>
        services.Insert(0, new ServiceDescriptor(type.GetInterface($"I{type.Name}") ?? throw new MissingMemberException(type.Name), listener));

    /// <summary>Makes a class that calls the handlers, which are in its fields because it may not see the SDK.</summary>
    [RequiresDynamicCode(Why), RequiresUnreferencedCode(Why)]
    private static object Listen(ModuleBuilder module, Type type, Event[] events)
    {
        var made = module.DefineType($"Vittas.{type.Name}", TypeAttributes.Public | TypeAttributes.Sealed, type);
        var fields = new List<(string Name, Delegate Handler)>();
        foreach (var method in type.GetMethods().Where(method => method.IsVirtual && !method.IsFinal))
        {
            if (method.Name == "get_EnableResolveFieldValue")
            {
                var code = Override(made, method).GetILGenerator();
                code.Emit(OpCodes.Ldc_I4_1);
                code.Emit(OpCodes.Ret);
            }
            var wanted = events.FirstOrDefault(each => each.Name == method.Name);
            var parameters = method.GetParameters();
            if (wanted == null || parameters.Length == 0 || method.ReturnType != wanted.Handler.Method.ReturnType)
            {
                continue;
            }
            // An error comes last, and the work that an event is about comes first
            var argument = wanted.IsAboutLast ? parameters.Length : 1;
            var given = parameters[argument - 1].ParameterType;
            // Until version 15, an event of a subscription comes in a struct that nobody can keep
            var part = given.IsByRefLike ? given.GetProperty("Subscription")?.GetMethod : null;
            if (given.IsValueType && part == null || given.IsGenericParameter)
            {
                continue;
            }
            var field = $"on{fields.Count}";
            fields.Add((field, wanted.Handler));
            Call(Override(made, method), made.DefineField(field, wanted.Handler.GetType(), FieldAttributes.Public), argument, part);
        }
        return Make(made, fields);
    }

    /// <summary>An error filter that changes nothing.</summary>
    [RequiresDynamicCode(Why), RequiresUnreferencedCode(Why)]
    private static object Filter(ModuleBuilder module, Type type)
    {
        var made = module.DefineType("Vittas.ErrorFilter", TypeAttributes.Public | TypeAttributes.Sealed, typeof(object), [type]);
        Action<object> handler = ResolverSteps.Notice;
        var code = Override(made, type.GetMethod("OnError")!).GetILGenerator();
        var field = made.DefineField("on0", handler.GetType(), FieldAttributes.Public);
        code.Emit(OpCodes.Ldarg_0);
        code.Emit(OpCodes.Ldfld, field);
        code.Emit(OpCodes.Ldarg_1);
        code.Emit(OpCodes.Callvirt, handler.GetType().GetMethod("Invoke")!);
        code.Emit(OpCodes.Ldarg_1);
        code.Emit(OpCodes.Ret);
        return Make(made, [("on0", handler)]);
    }

    [RequiresDynamicCode(Why), RequiresUnreferencedCode(Why)]
    private static void Call(MethodBuilder method, FieldBuilder field, int argument, MethodInfo? part)
    {
        var code = method.GetILGenerator();
        code.Emit(OpCodes.Ldarg_0);
        code.Emit(OpCodes.Ldfld, field);
        if (part == null)
        {
            code.Emit(OpCodes.Ldarg, (short)argument);
        }
        else
        {
            code.Emit(OpCodes.Ldarga, (short)argument);
            code.Emit(OpCodes.Call, part);
        }
        code.Emit(OpCodes.Callvirt, field.FieldType.GetMethod("Invoke")!);
        code.Emit(OpCodes.Ret);
    }

    [RequiresDynamicCode(Why), RequiresUnreferencedCode(Why)]
    private static MethodBuilder Override(TypeBuilder type, MethodInfo method)
    {
        var made = type.DefineMethod(
            method.Name,
            method.Attributes & ~(MethodAttributes.Abstract | MethodAttributes.NewSlot),
            method.CallingConvention
        );
        // Such as the type of the keys in a batch
        var generic = method.GetGenericArguments();
        if (generic.Length > 0)
        {
            var names = made.DefineGenericParameters([.. generic.Select(each => each.Name)]);
            for (var index = 0; index < generic.Length; index++)
            {
                names[index].SetGenericParameterAttributes(generic[index].GenericParameterAttributes);
            }
        }
        var own = made.GetGenericArguments();
        made.SetReturnType(method.ReturnType);
        made.SetParameters([.. method.GetParameters().Select(parameter => In(parameter.ParameterType, own))]);
        return made;
    }

    /// <summary>The same type for the generic parameters of the method that takes the place of another.</summary>
    [RequiresDynamicCode(Why), RequiresUnreferencedCode(Why)]
    private static Type In(Type type, Type[] own) =>
        type.IsGenericMethodParameter ? own[type.GenericParameterPosition]
        : type is { ContainsGenericParameters: true, IsGenericType: true }
            ? type.GetGenericTypeDefinition().MakeGenericType([.. type.GetGenericArguments().Select(each => In(each, own))])
        : type;

    [RequiresDynamicCode(Why), RequiresUnreferencedCode(Why)]
    private static object Make(TypeBuilder type, IEnumerable<(string Name, Delegate Handler)> fields)
    {
        var made = type.CreateType();
        var listener = Activator.CreateInstance(made)!;
        foreach (var (name, handler) in fields)
        {
            made.GetField(name)!.SetValue(listener, handler);
        }
        return listener;
    }
}
