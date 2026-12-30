using System.Net.Http;
using KhonLabs.VittasSdk.Clean;

namespace KhonLabs.VittasSdk.Core;

/// <summary>Why a step failed, the way it is sent.</summary>
/// <param name="IsError">Not when it was expected, as in a guard that rejects a request.</param>
internal sealed record Problem(string Type, string Message, bool IsError);

/// <summary>The event of OpenTelemetry for an exception.</summary>
internal sealed record ExceptionEvent(string Type, string Message, string Stack, long At);

/// <summary>What a step ended with.</summary>
internal sealed class Failure
{
    /// <summary>Whether an exception that comes later is the one that this step did not know.</summary>
    private readonly Func<Exception, bool>? isIt;
    private readonly string type;
    private readonly string message;

    /// <summary>The app may have given up on purpose, and then all went as it wanted.</summary>
    private readonly bool isGivenUp;
    private bool isExpected;
    private string? stack;

    /// <summary>A job can fail with what one of its steps failed with, and it still happened once.</summary>
    private int isTold;
    private readonly long at = Clock.NanosecondsOf(DateTime.UtcNow);

    private Failure(Exception? thrown, string type, string message, Func<Exception, bool>? isIt, bool isGivenUp)
    {
        Thrown = thrown;
        this.type = type;
        this.message = message;
        this.isIt = isIt;
        this.isGivenUp = isGivenUp;
    }

    public Exception? Thrown { get; private set; }

    public static Failure Of(Exception thrown) => new(thrown, "", "", null, false);

    /// <summary>
    /// The app stopped waiting. An exception that comes later can still say that this was because it took too long.
    /// </summary>
    public static Failure GivenUp() =>
        new(null, "canceled", "", later => later is OperationCanceledException { InnerException: TimeoutException }, true);

    /// <summary>For a library that says that something failed, but not with which exception.</summary>
    /// <param name="isIt">Recognizes the exception when it passes another step.</param>
    public static Failure Without(string type, string message, Func<Exception, bool> isIt) =>
        new(null, type, message, isIt, false);

    /// <summary>For a library that wrote down what the exception was, and kept it.</summary>
    /// <param name="stack">What <c>ToString</c> gave, which starts with the message again.</param>
    public static Failure Told(string type, string message, string stack) =>
        new(null, type, message, null, false) { stack = stack };

    /// <summary>
    /// For another service that said no. That is a failure whatever the app made of it, and the number says it all.
    /// </summary>
    public static Failure Answered(int status) => new(null, $"{status}", "", null, false);

    /// <summary>For input that was refused without an exception. The app answers what it wants.</summary>
    /// <param name="fields">Those that were not accepted, one on each line.</param>
    public static Failure Refused(string fields) =>
        new(null, "InvalidInput", InvalidInput.MessageAbout(fields), null, false) { isExpected = true };

    /// <summary>For an error that the app made for the caller to read, whatever the status of the answer is.</summary>
    public static Failure Answer(Exception? thrown, string type, string message) =>
        new(thrown, type, message, null, false) { isExpected = true };

    /// <summary>Called under the lock of the request.</summary>
    public void Learn(Exception later)
    {
        if (Thrown == null && isIt != null && isIt(later))
        {
            Thrown = later;
        }
    }

    public (Problem, ExceptionEvent?) Judge(Step step, Outcome outcome)
    {
        var isError = !isExpected && IsError(step.Layer, outcome);
        if (Thrown is not { } thrown)
        {
            var told = new Problem(type, Message.Clean(message), isError);
            var isNews = isError && stack != null && Interlocked.Exchange(ref isTold, 1) == 0;
            return (told, isNews ? new ExceptionEvent(type, told.Message, Causes.StackIn(stack!, told), at) : null);
        }
        var problem = new Problem(TypeOf(thrown), MessageOf(thrown, step.ServerAddress()), isError);
        if (Causes.RootOf(thrown) is var root && InvalidInput.IsAbout(root))
        {
            step.Describe(Names.Invalid, Safely.Get(() => InvalidInput.In(root), "") is { Length: > 0 } fields ? fields : null);
        }
        var isEvent = isError && (step.Entry?.IsNew(thrown) ?? true);
        return (problem, isEvent ? new ExceptionEvent(problem.Type, problem.Message, StackOf(thrown, problem), at) : null);
    }

    /// <summary>For an exception that belongs to no step, such as one in a line of the log.</summary>
    public static ExceptionEvent Describe(Exception thrown)
    {
        var problem = new Problem(TypeOf(thrown), MessageOf(thrown, null), true);
        return new ExceptionEvent(
            problem.Type,
            problem.Message,
            StackOf(thrown, problem),
            Clock.NanosecondsOf(DateTime.UtcNow)
        );
    }

    /// <summary>
    /// .NET throws exceptions for things that are expected too, such as an order that does not exist. Whether it was
    /// expected shows in what the app made of it.
    /// </summary>
    private bool IsError(Layer layer, Outcome outcome)
    {
        if (outcome == Outcome.Abandoned && (isGivenUp && Thrown == null || Thrown != null && Causes.IsDisconnected(Thrown)))
        {
            return false;
        }
        var isUnanswered = outcome is Outcome.Failed or Outcome.Unknown;
        return layer switch
        {
            Layer.External => !isGivenUp || Thrown != null || isUnanswered,
            // Such as an email address that is already taken
            Layer.Db => outcome != Outcome.Rejected
                || !(Thrown == null ? Causes.IsConstraintOfMySql(type) : Causes.IsConstraint(Thrown)),
            Layer.Provider => isUnanswered,
            _ => outcome != Outcome.Rejected,
        };
    }

    private static string TypeOf(Exception thrown)
    {
        var state = Causes.SqlStateOf(thrown);
        if (state.Length > 0)
        {
            return state;
        }
        var name = Causes.RootOf(thrown).GetType().FullName ?? "Exception";
        // The rest is the version of each library that a generic type has in it
        var generic = name.IndexOf('`');
        return generic < 0 ? name : name[..generic];
    }

    /// <summary>The message is code of the app, which can fail as well.</summary>
    private static string MessageOf(Exception thrown, string? server)
    {
        try
        {
            var root = Causes.RootOf(thrown);
            if (InvalidInput.IsAbout(root))
            {
                return InvalidInput.MessageAbout(InvalidInput.In(root));
            }
            var text = Message.Clean(root.Message);
            // The address in it is the one of the socket, and the step knows the one that the app asked for
            return root is HttpRequestException { HttpRequestError: HttpRequestError.ConnectionError } && server != null
                ? $"Could not connect to {server}: {text}"
                : text;
        }
        catch (Exception)
        {
            return "The exception could not say what it is";
        }
    }

    private static string StackOf(Exception thrown, Problem problem) =>
        $"{problem.Type}: {problem.Message}{Causes.StackOf(thrown)}";
}
