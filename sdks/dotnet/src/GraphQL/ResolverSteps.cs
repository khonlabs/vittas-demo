using System.Runtime.CompilerServices;
using System.Text.RegularExpressions;
using KhonLabs.VittasSdk.Core;
using KhonLabs.VittasSdk.Libraries;

namespace KhonLabs.VittasSdk.GraphQL;

/// <summary>
/// Measures the functions that find the value of a field. The server does not tell about fields that only read a property.
/// </summary>
internal static partial class ResolverSteps
{
    private static readonly StepOptions Nothing = new("", Layer.Handler, "");

    /// <summary>What was made of each field of an operation, which the server keeps to run the operation again.</summary>
    private static readonly ConditionalWeakTable<object, StepOptions> Known = [];

    /// <summary>Codes with which an app hides from its callers what went wrong.</summary>
    [GeneratedRegex("internal|unexpected|unknown|server", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Unexpected { get; }

    /// <summary>Codes of the server for what only the app can have caused, such as a policy that does not exist.</summary>
    [GeneratedRegex("^EXEC_|^AUTH_(?:NO_DEFAULT_POLICY|POLICY_NOT_FOUND)$")]
    private static partial Regex Broken { get; }

    public static IDisposable Start(object field) =>
        Safely.Get(
            () =>
            {
                if (Place.Step.Entry == null || Peek.At<object>(field, "Selection") is not { } selection)
                {
                    return Scope.None;
                }
                var options = Known.GetValue(selection, _ => Describe(field, selection));
                return options == Nothing ? Scope.None : Scope.Start(Step.Start(options), scope => scope.Step.End(scope.Failure));
            },
            Scope.None
        );

    private static StepOptions Describe(object field, object selection)
    {
        // Such as `Order.customer`
        var name = Peek.At<object>(Peek.At<object>(selection, "Field"), "Coordinate")?.ToString() ?? "resolver";
        if (name.Contains(".__", StringComparison.Ordinal))
        {
            // The server itself answers questions about the schema
            return Nothing;
        }
        var root = Peek.At<string>(Peek.At<object>(Peek.At<object>(field, "Operation"), "RootType"), "Name");
        var options = new StepOptions(name, Layer.Handler, "GraphQL resolver");
        // The others are asked once for every item of a list
        return name.StartsWith($"{root}.", StringComparison.Ordinal) ? options : options.Lazy();
    }

    /// <summary>An error on its way to the filters of the app, which may not keep the exception.</summary>
    public static void Notice(object error) =>
        Safely.Run(() =>
        {
            if (Place.Current is Scope scope)
            {
                scope.Thrown = Peek.At<Exception>(error, "Exception");
            }
        });

    /// <summary>
    /// The error is in the answer now, which still has status 200. An exception is a failure, unless the app gave it a code
    /// that tells the caller what it was. An error without an exception was made for the caller to read.
    /// </summary>
    public static void Fail(object error) =>
        Safely.Run(() =>
        {
            var scope = Place.Current as Scope;
            var thrown = Peek.At<Exception>(error, "Exception") ?? scope?.Thrown;
            var code = Peek.At<string>(error, "Code");
            if (scope != null)
            {
                scope.Thrown = null;
            }
            var message = Peek.At<string>(error, "Message") ?? "";
            var isBroken = thrown == null && code != null && Broken.IsMatch(code);
            var isAnswer = !isBroken && (thrown == null || !string.IsNullOrEmpty(code) && !Unexpected.IsMatch(code));
            var failure =
                isAnswer ? Failure.Answer(thrown, string.IsNullOrEmpty(code) ? "GraphQLError" : code, message)
                : isBroken ? Failure.Without(code!, message, _ => false)
                : Failure.Of(thrown!);
            if (scope != null)
            {
                scope.Failure = isAnswer ? scope.Failure ?? failure : failure;
            }
            if (!isAnswer)
            {
                Place.Step.Entry?.Fail(failure);
            }
        });
}
