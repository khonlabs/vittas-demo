using System.Diagnostics;

namespace KhonLabs.VittasSdk.Core;

/// <summary>
/// The request or job that steps belong to. Whether an exception in one of them is a failure depends on how it ends: a
/// service that finds nothing throws one as well, and the caller gets a 404 for it.
/// </summary>
/// <param name="isSampled">
/// Whether others keep the trace, which whoever started it has decided. Vittas gets all of it either way, and only passes
/// this on.
/// </param>
/// <param name="hasRemoteParent">What it goes under ran in another process, or was another request or job.</param>
/// <param name="activity">Says it instead when there is one, because the app can still change its mind.</param>
internal sealed class Entry(
    IStepSink sink,
    ActivityTraceId traceId,
    bool isSampled = true,
    bool hasRemoteParent = false,
    Activity? activity = null
)
{
    /// <summary>
    /// Work that starts this long after its request or job is not a part of it anymore. A loop that it started can run for
    /// as long as the app does.
    /// </summary>
    private static readonly TimeSpan MaxLeftover = TimeSpan.FromSeconds(5);

    /// <summary>
    /// A step that began before can take longer, such as an import. But one with a loop in it may never end either.
    /// </summary>
    private static readonly TimeSpan MaxLongWork = TimeSpan.FromMinutes(10);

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

    /// <summary>The caller knows how it went, so what fails from now on does not wait for that.</summary>
    private bool isDecided;
    private long endedAt;

    /// <summary>When it was, on the clock of <see cref="Stopwatch"/>. Tests change it.</summary>
    internal long EndedAt
    {
        get => Volatile.Read(ref endedAt);
        set => Volatile.Write(ref endedAt, value);
    }

    /// <summary>Each with what it happened in, if that can be tried again.</summary>
    private readonly List<(Failure Failure, string? In)> hidden = [];
    private Failure? reported;

    public object Gate { get; } = new();
    public IStepSink Sink { get; } = sink;
    public ActivityTraceId TraceId { get; } = traceId;
    public bool IsSampled => activity?.Recorded ?? isSampled;
    public bool HasRemoteParent { get; } = hasRemoteParent;
    public Clock Clock { get; } = Clock.Start();
    public Step Root { get; private set; } = Step.None;

    /// <summary>What went wrong although the answer says that all is well.</summary>
    public Failure? Hidden
    {
        get
        {
            lock (Gate)
            {
                return hidden.Count == 0 ? null : hidden[0].Failure;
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

    /// <summary>What the request is called when its address does not say it.</summary>
    public string? Name { get; private set; }

    public void Begin(Step root) => Root = root;

    /// <summary>A request can ask for several things, and the first one gives it its name.</summary>
    public void Describe(string name, IEnumerable<KeyValuePair<string, object>> attributes)
    {
        lock (Gate)
        {
            if (Name != null)
            {
                return;
            }
            Name = name;
            Root.Rename(name);
            foreach (var (key, value) in attributes)
            {
                Root.Describe(key, value);
            }
        }
    }

    public bool IsDecided
    {
        get
        {
            lock (Gate)
            {
                return isDecided;
            }
        }
    }

    /// <summary>
    /// It ended so long ago that what runs now only has its place because nothing replaced that.
    /// </summary>
    /// <param name="around">The step around the work.</param>
    public bool IsLongOver(Step around) =>
        EndedAt is not 0 and var end
        && Stopwatch.GetElapsedTime(end) is var passed
        && (passed > MaxLongWork || passed > MaxLeftover && !around.IsRunning);

    /// <param name="within">What failed, when a library can try the same again.</param>
    public void Fail(Failure failure, string? within = null)
    {
        lock (Gate)
        {
            if (hidden.Count < MaxFailures)
            {
                hidden.Add((failure, within));
            }
        }
    }

    /// <summary>It went well this time, so what went wrong before does not matter.</summary>
    public void Forgive(string within)
    {
        lock (Gate)
        {
            hidden.RemoveAll(known => known.In == within);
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
            if (!isDecided)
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

    /// <summary>The request or job is over.</summary>
    public void End(Outcome outcome)
    {
        EndedAt = Stopwatch.GetTimestamp();
        Decide(outcome);
    }

    /// <summary>
    /// Decides about everything that failed until now, and about each later failure at once. A connection that stays open for
    /// hours does this when the app has accepted it, so what fails on it shows right away.
    /// </summary>
    public void Decide(Outcome outcome)
    {
        FailedStep[] failed;
        lock (Gate)
        {
            isDecided = true;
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
            if (!isDecided || recorded.Any(known => Causes.IsSame(thrown, known)))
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
