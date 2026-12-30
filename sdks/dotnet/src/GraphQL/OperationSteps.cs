using System.Collections;
using System.Diagnostics;
using System.Text.RegularExpressions;
using KhonLabs.VittasSdk.Core;
using KhonLabs.VittasSdk.Libraries;
using KhonLabs.VittasSdk.Send;

namespace KhonLabs.VittasSdk.GraphQL;

/// <summary>
/// Every request to a GraphQL server has the same address and is answered with status 200, so the operation says which
/// request it is. One that comes over a WebSocket is a job of its own, and so is each event of a subscription.
/// </summary>
internal static partial class OperationSteps
{
    private const string Native = "GraphQL operation";

    private sealed record Operation(string Kind, string Name)
    {
        public string Title => $"{Kind} {Name}";

        public KeyValuePair<string, object>[] Attributes => [new(Names.GraphQLType, Kind), new(Names.GraphQLName, Name)];
    }

    /// <summary>An operation runs that the server has accepted.</summary>
    public static IDisposable Execute(object request) =>
        Safely.Get(
            () =>
            {
                if (Sdk.Running == null || OperationIn(request) is not { } operation)
                {
                    return Scope.None;
                }
                if (Place.Step.Entry is { } entry)
                {
                    if (entry.Root.Layer == Layer.Request)
                    {
                        entry.Describe(operation.Title, operation.Attributes);
                    }
                    return new Ending(request, entry);
                }
                // It mostly waits for its events, which are jobs of their own
                return operation.Kind == "subscription" ? Scope.None : StartJob(operation, request);
            },
            Scope.None
        );

    /// <summary>The answer stays open for as long as someone listens, so the request is over when it begins.</summary>
    public static IDisposable Subscribe(object subscription)
    {
        Safely.Run(() => Place.Step.Entry?.StayOpen());
        return Scope.None;
    }

    public static IDisposable Receive(object request) =>
        Safely.Get(() => Sdk.Running != null && OperationIn(request) is { } operation ? StartJob(operation, null) : Scope.None, Scope.None);

    /// <summary>
    /// Something went wrong outside of the resolvers. The server also tells about operations that it does not understand,
    /// which are mistakes of the caller.
    /// </summary>
    public static void Fail(object error) =>
        Safely.Run(() =>
        {
            if (error is Exception thrown and not OperationCanceledException && !IsAnswer(thrown))
            {
                Place.Step.Entry?.Fail(Failure.Of(thrown));
            }
        });

    private static bool IsAnswer(Exception thrown) =>
        thrown.GetType().FullName is "HotChocolate.Language.SyntaxException"
        || thrown.GetType().FullName == "HotChocolate.GraphQLException"
            && (Peek.At<IEnumerable>(thrown, "Errors")?.Cast<object>() ?? []).All(error => Peek.At<Exception>(error, "Exception") == null);

    private static IDisposable StartJob(Operation operation, object? request) =>
        Scope.Start(
            Step.StartEntry(
                new StepOptions(operation.Title, Layer.Job, Native, operation.Attributes),
                new Entry(Sdk.Running!, ActivityTraceId.CreateRandom()),
                ActivitySpanId.CreateRandom(),
                default
            ),
            scope =>
            {
                CheckAnswer(request, scope.Step.Entry!);
                Job.Finish(scope.Step, null);
            }
        );

    private sealed class Ending(object request, Entry entry) : IDisposable
    {
        public void Dispose() => Safely.Run(() => CheckAnswer(request, entry));
    }

    /// <summary>
    /// A resolver that finds nothing for a field that must have a value does not fail itself. The server notices when it
    /// puts the answer together, and leaves out everything around that field.
    /// </summary>
    private static void CheckAnswer(object? request, Entry entry)
    {
        foreach (var error in Peek.At<IEnumerable>(Peek.At<object>(request, "Result"), "Errors") ?? Array.Empty<object>())
        {
            if (Peek.At<string>(error, "Code") == "HC0018")
            {
                var field = Index.Replace(Peek.At<object>(error, "Path")?.ToString() ?? "", "").Trim('/').Replace('/', '.');
                entry.Fail(Failure.Without("HC0018", $"{Peek.At<string>(error, "Message")} It was {field}", _ => false));
            }
        }
    }

    /// <summary>The place in a list, as in <c>/orders[0]/customer</c>.</summary>
    [GeneratedRegex("""\[\d+\]""")]
    private static partial Regex Index { get; }

    /// <summary>One without a name is known by the first field that it asks for.</summary>
    private static Operation? OperationIn(object request)
    {
        var found = Peek.At<object>(Peek.At<object>(request, "Operation"), "Definition") ?? DefinitionIn(request);
        if (found == null)
        {
            return null;
        }
        var fields = Peek.At<IEnumerable>(Peek.At<object>(found, "SelectionSet"), "Selections")?.Cast<object>() ?? [];
        var first = fields.FirstOrDefault(field => field.GetType().Name == "FieldNode");
        var kind = Peek.At<object>(found, "Operation")?.ToString()?.ToLowerInvariant() ?? "query";
        return new Operation(kind, NameOf(found) ?? NameOf(first) ?? "anonymous");
    }

    /// <summary>A request of version 16 and later only has the text that came, which can have several operations.</summary>
    private static object? DefinitionIn(object request)
    {
        var asked = Peek.At<string>(Peek.At<object>(request, "Request"), "OperationName");
        var document = Peek.At<object>(Peek.At<object>(request, "OperationDocumentInfo"), "Document");
        return (Peek.At<IEnumerable>(document, "Definitions")?.Cast<object>() ?? [])
            .Where(definition => definition.GetType().Name == "OperationDefinitionNode")
            .FirstOrDefault(definition => string.IsNullOrEmpty(asked) || NameOf(definition) == asked);
    }

    private static string? NameOf(object? node) => Peek.At<string>(Peek.At<object>(node, "Name"), "Value");
}
