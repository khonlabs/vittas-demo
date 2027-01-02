using System.Diagnostics;

namespace KhonLabs.VittasSdk.Core;

/// <summary>One part of a request or job.</summary>
/// <remarks>
/// Everything that changes is guarded by the lock of its <see cref="Core.Entry"/>, because an app can work on one request
/// with many threads. <c>formal/Steps.tla</c> has the rules that this class follows, and what was proven about them.
/// </remarks>
internal sealed class Step : IPlace
{
    /// <summary>Work outside of a request or job is not measured, and has this step.</summary>
    public static readonly Step None = new();

    /// <summary>Work that ends faster than this and calls nothing else does not help explain a slow request.</summary>
    public const long Notable = 1_000_000;

    /// <summary>
    /// Work that starts itself again and again, such as polling, puts every round inside the one before it. Without an
    /// end, the first request that started it would keep every round in memory for as long as the app runs.
    /// </summary>
    public const int MaxDepth = 100;

    private readonly Entry? entry;
    private readonly Step? around;
    private readonly int depth;
    private readonly StepOptions options;
    private List<KeyValuePair<string, object>>? attributes;

    /// <summary>It is worth sending, and so is everything around it.</summary>
    private bool isKept;
    private bool hasEnded;
    private long? stoppedAt;
    private Action? closing;

    /// <summary>It failed, and nobody knows yet what the caller got for it.</summary>
    private bool isUndecided;
    private bool isSent;

    private Step()
    {
        options = new StepOptions("", Layer.Provider, "");
        Name = "";
        // Nothing is ever started inside of it
        hasEnded = true;
    }

    private Step(
        StepOptions options,
        Entry entry,
        Step? around,
        ActivitySpanId id,
        ActivitySpanId parentId,
        long? startedAt = null
    )
    {
        this.options = options;
        this.entry = entry;
        this.around = around;
        depth = around == null ? 0 : around.depth + 1;
        Id = id;
        ParentId = parentId;
        Name = options.Name;
        Layer = options.Layer;
        attributes = options.Attributes == null ? null : [.. options.Attributes];
        StartedAt = startedAt ?? entry.Clock.Now;
    }

    public ActivitySpanId Id { get; }

    /// <summary>What it goes under: a step, or one of another service.</summary>
    public ActivitySpanId ParentId { get; }
    public string Name { get; private set; }
    public long StartedAt { get; }
    public long EndedAt { get; private set; }

    /// <summary>What it failed with, once that is decided.</summary>
    public Problem? Problem { get; private set; }

    /// <summary>What went wrong for the first time in this step.</summary>
    public ExceptionEvent? Exception { get; private set; }
    public Layer Layer { get; private set; }

    /// <summary>
    /// Whether it is a request or job. The app can also have steps that belong to the request as a whole, such as writing
    /// the answer.
    /// </summary>
    public bool IsEntry => entry != null && around == null;
    public string NativeName => options.NativeName;
    public Entry? Entry => entry;
    public IReadOnlyList<KeyValuePair<string, object>> Attributes => attributes ?? [];

    Step IPlace.Step => this;

    /// <summary>Starts a step inside the request or job of the running code.</summary>
    public static Step Start(StepOptions options) => Start(options, Place.Current, null);

    /// <param name="id">When someone else has told another service already what the step is called.</param>
    public static Step Start(StepOptions options, IPlace? place, ActivitySpanId? id = null)
    {
        var around = place?.Step ?? None;
        return around.entry == null || around.depth >= MaxDepth || around.IsLongOver
            ? None
            : around.StartInside(options, id ?? ActivitySpanId.CreateRandom());
    }

    /// <summary>
    /// Starts a request or job. They are always sent, and can go on with the trace of another service.
    /// </summary>
    public static Step StartEntry(StepOptions options, Entry entry, ActivitySpanId id, ActivitySpanId parentId)
    {
        var step = new Step(options, entry, null, id, parentId) { isKept = true };
        entry.Begin(step);
        return step;
    }

    /// <summary>
    /// Adds work that is over already, for a library that only tells about it later. It was inside the other step, whatever
    /// the clock says that the library has used.
    /// </summary>
    public static void Record(StepOptions options, Step around, long startedAt, long endedAt)
    {
        if (around.entry is not { } entry || around.depth >= MaxDepth)
        {
            return;
        }
        var now = entry.Clock.Now;
        var start = Math.Clamp(startedAt, around.StartedAt, now);
        var step = around.StartInside(options, ActivitySpanId.CreateRandom(), start);
        step.stoppedAt = Math.Clamp(endedAt, start, now);
        step.End();
    }

    private Step StartInside(StepOptions inside, ActivitySpanId id, long? startedAt = null)
    {
        var step = new Step(inside, entry!, this, id, Id, startedAt);
        lock (entry!.Gate)
        {
            if (!inside.IsLazy)
            {
                step.KeepLocked();
            }
        }
        return step;
    }

    /// <summary>The server that the step calls, such as <c>db:5432</c>, or nothing.</summary>
    public string? ServerAddress()
    {
        if (Layer is not (Layer.External or Layer.Db))
        {
            return null;
        }
        var host = Attribute(Names.Server);
        var port = Attribute(Names.Port);
        return host == null || port == null ? host?.ToString() : $"{host}:{port}";
    }

    private object? Attribute(string name)
    {
        foreach (var (key, value) in Attributes)
        {
            if (key == name)
            {
                return value;
            }
        }
        return null;
    }

    /// <summary>Adds what is known only after the step has started. Nothing is too late until it is sent.</summary>
    public void Describe(string name, object? value)
    {
        if (entry == null || value == null)
        {
            return;
        }
        lock (entry.Gate)
        {
            if (!isSent)
            {
                attributes ??= [];
                attributes.RemoveAll(known => known.Key == name);
                attributes.Add(new(name, value));
            }
        }
    }

    /// <summary>Gives the step a name that is known only after it has started.</summary>
    public void Rename(string name)
    {
        if (entry == null)
        {
            return;
        }
        lock (entry.Gate)
        {
            if (!isSent)
            {
                Name = name;
            }
        }
    }

    /// <summary>Changes the kind of the step, for a library that says only later what it does.</summary>
    public void Become(Layer layer)
    {
        if (entry == null)
        {
            return;
        }
        lock (entry.Gate)
        {
            if (!isSent)
            {
                Layer = layer;
            }
        }
    }

    /// <summary>
    /// Makes sure that the step is sent, however short it was, because something ran inside it. It may already have ended
    /// when work it left behind starts.
    /// </summary>
    public void Keep()
    {
        if (entry == null)
        {
            return;
        }
        lock (entry.Gate)
        {
            KeepLocked();
        }
    }

    private void KeepLocked()
    {
        // Whatever is around a kept step is kept already
        for (var step = this; step is { isKept: false }; step = step.around)
        {
            step.isKept = true;
            step.SendWhenReady();
        }
    }

    private void SendWhenReady()
    {
        if (isKept && hasEnded && !isUndecided && !isSent)
        {
            isSent = true;
            entry!.Sink.Add(this, around == null);
        }
    }

    /// <summary>The request or job of this step has long ended, so nothing that starts now belongs to it.</summary>
    public bool IsLongOver => entry != null && entry.IsLongOver(this);

    /// <summary>It is not over, or one around it is not.</summary>
    public bool IsRunning
    {
        get
        {
            lock (entry!.Gate)
            {
                for (var step = this; step != null; step = step.around)
                {
                    if (!step.hasEnded)
                    {
                        return true;
                    }
                }
                return false;
            }
        }
    }

    public bool HasEnded
    {
        get
        {
            if (entry == null)
            {
                return true;
            }
            lock (entry.Gate)
            {
                return hasEnded;
            }
        }
    }

    /// <summary>The work is over, but not yet known is how it went. Ends when that is.</summary>
    /// <param name="at">When that was, if not now.</param>
    public void Stop(long? at = null)
    {
        if (entry == null)
        {
            return;
        }
        lock (entry.Gate)
        {
            if (!hasEnded)
            {
                stoppedAt = at ?? entry.Clock.Now;
            }
        }
    }

    /// <summary>For what has to be added to the step before it is over.</summary>
    public void BeforeEnd(Action work)
    {
        if (entry == null)
        {
            return;
        }
        lock (entry.Gate)
        {
            closing = hasEnded ? null : closing + work;
        }
    }

    public void End() => Finish(null);

    /// <summary>Ends a step that failed. What that means waits until it is known what the caller got for it.</summary>
    public void End(Exception? thrown) => Finish(thrown == null ? null : Failure.Of(thrown));

    public void End(Failure? failure) => Finish(failure);

    private void Finish(Failure? failure)
    {
        if (entry == null)
        {
            return;
        }
        if (Interlocked.Exchange(ref closing, null) is { } work)
        {
            Safely.Run(work);
        }
        lock (entry.Gate)
        {
            if (hasEnded)
            {
                return;
            }
            hasEnded = true;
            EndedAt = Math.Max(stoppedAt ?? entry.Clock.Now, StartedAt);
            isUndecided = failure != null;
            if (failure == null)
            {
                if (EndedAt - StartedAt >= Notable)
                {
                    KeepLocked();
                }
                SendWhenReady();
                return;
            }
        }
        entry.DecideLater(this, failure);
    }

    /// <summary>Says what a failure meant. The step is sent, however short it was.</summary>
    public void Decide(Problem? problem, ExceptionEvent? exception)
    {
        lock (entry!.Gate)
        {
            Problem = problem;
            Exception = exception;
            isUndecided = false;
            KeepLocked();
            SendWhenReady();
        }
    }

    /// <summary>What only a request or job knows, right before it ends.</summary>
    public void Mark(Problem problem, ExceptionEvent? exception)
    {
        lock (entry!.Gate)
        {
            if (!isSent)
            {
                Problem ??= problem;
                Exception ??= exception;
            }
        }
    }
}
