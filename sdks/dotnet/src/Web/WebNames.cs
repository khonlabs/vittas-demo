using System.Collections.Concurrent;
using System.Reflection;
using System.Text.RegularExpressions;
using KhonLabs.VittasSdk.Core;

namespace KhonLabs.VittasSdk.Web;

/// <summary>Describes the functions that a request passes through.</summary>
/// <remarks>
/// ASP.NET Core uses the same kind of function for everything, and does not say which one checks permissions, so the name
/// decides. An app can correct a wrong guess with <see cref="VittasOptions.Layers"/>.
/// </remarks>
internal static partial class WebNames
{
    [GeneratedRegex(
        """(?i:auth|guard|permission|jwt|csrf|forgery|acl|rbac)|^(?:Require|Ensure|Verify|Check|Only|Protect|Restrict)(?=[A-Z])"""
    )]
    private static partial Regex Guard { get; }

    [GeneratedRegex("valid|schema|parse|multipart|sanitiz", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Pipe { get; }

    /// <summary>What the compiler calls a function inside another one, as in <c>&lt;Main>g__Log|0_1</c>.</summary>
    [GeneratedRegex("""^<.*>g__(\w+)\|""")]
    private static partial Regex LocalFunction { get; }

    private static readonly string[] Frameworks = ["Microsoft.", "System.", "Grpc."];

    private static readonly ConcurrentDictionary<(Type, Layer, string), StepOptions> Known = [];

    /// <summary>What the app says about the layer of a function, by its name.</summary>
    public static IReadOnlyDictionary<string, string> Declared { get; set; } = new Dictionary<string, string>();

    /// <param name="usual">The layer when the name does not say anything else.</param>
    public static StepOptions Describe(Type type, Layer usual, string nativeName) =>
        Known.GetOrAdd((type, usual, nativeName), key => Describe(NameOf(key.Item1), key.Item1, key.Item2, key.Item3));

    /// <param name="owner">What has the function, which says whether it is part of the app.</param>
    public static StepOptions Describe(string name, Type? owner, Layer usual, string nativeName)
    {
        // `UseAuthorization` adds a class that is called AuthorizationMiddlewareInternal
        name = IsFramework(owner) && name.EndsWith("Internal", StringComparison.Ordinal) ? name[..^"Internal".Length] : name;
        var options = new StepOptions(name, LayerOf(name, usual), nativeName);
        // Every app has these, and most of them do nothing for most requests
        return IsFramework(owner) ? options.Lazy() : options.In(owner?.Namespace);
    }

    private static Layer LayerOf(string name, Layer usual)
    {
        if (Declared.TryGetValue(name, out var declared))
        {
            if (Enum.TryParse<Layer>(declared, true, out var layer) && Enum.IsDefined(layer))
            {
                return layer;
            }
            Safely.Warn($"\"{declared}\" is not a layer. The layer of {name} is guessed instead");
        }
        return Guard.IsMatch(name) ? Layer.Guard
            : Pipe.IsMatch(name) ? Layer.Pipe
            : usual;
    }

    public static bool IsFramework(Type? type) =>
        type?.Namespace is { } space
        && Frameworks.Any(framework => space.StartsWith(framework, StringComparison.Ordinal));

    /// <summary>Such as <c>Repository&lt;Order></c>, and with the class around it for one that is inside another.</summary>
    public static string NameOf(Type type)
    {
        var name = type.Name;
        var generic = name.IndexOf('`');
        if (generic >= 0)
        {
            name = $"{name[..generic]}<{string.Join(", ", type.GetGenericArguments().Select(NameOf))}>";
        }
        return type.IsNested && !type.IsGenericParameter && !IsMadeByCompiler(type.DeclaringType!)
            ? $"{NameOf(type.DeclaringType!)}.{name}"
            : name;
    }

    /// <summary>Such as <c>OrdersController.Create</c>, or nothing for a lambda, which has no name.</summary>
    public static string? NameOf(MethodInfo method)
    {
        if (LocalFunction.Match(method.Name) is { Success: true } local)
        {
            return local.Groups[1].Value;
        }
        return method.Name.Contains('<') || method.DeclaringType is not { } type || IsMadeByCompiler(type)
            ? null
            : $"{NameOf(type)}.{method.Name}";
    }

    private static bool IsMadeByCompiler(Type type) => type.Name.Contains('<');
}
