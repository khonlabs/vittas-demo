using System.Diagnostics;

namespace KhonLabs.VittasSdk.Core;

/// <summary>
/// The request or job that steps belong to. Whether an exception in one of them is a failure depends on how it ends: a
/// service that finds nothing throws one as well, and the caller gets a 404 for it.
/// </summary>
internal sealed class Entry(IStepSink sink, ActivityTraceId traceId)
{
    /// <summary>
    /// An app that goes on after so many failures, such as an import that skips broken lines, has dealt with the first
    /// ones. Without a limit, a job that runs for days would keep all of them in memory.
    /// </summary>
    public const int MaxFailures = 100;

    private sealed record FailedStep(Step Step, Failure Failure);

    /// <summary>The latest failures. Those that happened first are decided first, so the deepest step gets the exception.</summary>
    private readonly Queue<FailedStep> waiting = [];

    /// <summary>
    /// The latest exceptions that were recorded. The same one passes through several steps but is a single event.
    /// </summary>
    private readonly Queue<Exception> recorded = [];
    private bool hasEnded;
    private Failure? hidden;
    private Failure? reported;

    public object Gate { get; } = new();
    public IStepSink Sink { get; } = sink;
    public ActivityTraceId TraceId { get; } = traceId;
    public Clock Clock { get; } = Clock.Start();
    public Step Root { get; private set; } = Step.None;

    /// <summary>What went wrong although the answer says that all is well.</summary>
    public Failure? Hidden
    {
        get
        {
            lock (Gate)
            {
                return hidden;
            }
        }
    }

    /// <summary>What the app itself said went wrong.</summary>
    public Failure? Reported
    {
        get
        {
            lock (Gate)
            {
                return reported;
            }
        }
    }

    public void Begin(Step root) => Root = root;

    public void Fail(Failure failure)
    {
        lock (Gate)
        {
            hidden ??= failure;
        }
    }

    public void Report(Failure failure)
    {
        lock (Gate)
        {
            reported ??= failure;
        }
    }

    /// <summary>Decides about a failure when it is known how the request or job ended.</summary>
    public void DecideLater(Step step, Failure failure)
    {
        var outcome = Outcome.Unknown;
        FailedStep? ready = new(step, failure);
        lock (Gate)
        {
            if (!hasEnded)
            {
                if (failure.Thrown != null)
                {
                    Learn(failure.Thrown);
                }
                waiting.Enqueue(ready);
                if (waiting.Count <= MaxFailures)
                {
                    return;
                }
                ready = waiting.Dequeue();
                // The app went on after it
                outcome = Outcome.Succeeded;
            }
        }
        Decide(ready, outcome);
    }

    /// <summary>
    /// A library can say that a call failed without saying why. The exception that comes after it tells.
    /// </summary>
    public void Learn(Exception thrown)
    {
        lock (Gate)
        {
            foreach (var earlier in waiting)
            {
                earlier.Failure.Learn(thrown);
            }
        }
    }

    /// <summary>Decides about everything that failed until now, and about each later failure at once.</summary>
    public void Decide(Outcome outcome)
    {
        FailedStep[] failed;
        lock (Gate)
        {
            hasEnded = true;
            failed = [.. waiting];
            waiting.Clear();
        }
        foreach (var each in failed)
        {
            Decide(each, outcome);
        }
    }

    /// <summary>Not under the lock, because reading an exception runs code of the app.</summary>
    private static void Decide(FailedStep failed, Outcome outcome)
    {
        Problem? problem = null;
        ExceptionEvent? exception = null;
        try
        {
            (problem, exception) = failed.Failure.Judge(failed.Step, outcome);
        }
        catch (Exception mistake)
        {
            Safely.Report(mistake);
        }
        failed.Step.Decide(problem, exception);
    }

    /// <summary>Says whether this exception is a new event, and remembers it.</summary>
    public bool IsNew(Exception thrown)
    {
        lock (Gate)
        {
            // While the work goes on, only failures that too many others came after are decided
            if (!hasEnded || recorded.Any(known => Causes.IsSame(thrown, known)))
            {
                return false;
            }
            recorded.Enqueue(thrown);
            if (recorded.Count > MaxFailures)
            {
                recorded.Dequeue();
            }
            return true;
        }
    }
}
