using System.Diagnostics;

namespace KhonLabs.VittasSdk.Core;

/// <summary>
/// One request that the app received. It passes through many functions one after the other, and each of them is a step.
/// </summary>
/// <remarks>
/// The running code always belongs to this object and never to a single step of the pipeline, so the SDK does not have to
/// touch the context of the app between two functions.
/// </remarks>
internal sealed class RequestTrace : IPlace
{
    private readonly Entry entry;

    /// <summary>What runs now, or nothing while the framework itself works.</summary>
    private Step? current;
    private (Step Step, string Field)? refused;
    private (Step Step, Exception Exception)? caught;
    private int hasEnded;

    /// <summary>What goes on after the end is another matter, such as the messages on a connection.</summary>
    private bool isLetGo;

    private RequestTrace(Entry entry) => this.entry = entry;

    public Step Root => entry.Root;

    public Step Step
    {
        get
        {
            lock (entry.Gate)
            {
                return isLetGo ? Step.None : current ?? entry.Root;
            }
        }
    }

    /// <summary>
    /// ASP.NET Core has already told what this request is called, and <c>HttpClient</c> sends that on. So the SDK uses the
    /// same names, and never has to change a header.
    /// </summary>
    public static RequestTrace Start(IStepSink sink, StepOptions options, Activity? activity)
    {
        var isKnown = activity is { IdFormat: ActivityIdFormat.W3C };
        var isDecided = isKnown && (!OtherTelemetry.IsThere || OtherTelemetry.HasDecided(activity));
        var isFirst = !isKnown || activity!.ParentSpanId == default;
        if (isKnown && isFirst && !OtherTelemetry.IsThere)
        {
            // Nobody else decides about it, and a service behind this one may leave out what it is not told to keep
            activity!.ActivityTraceFlags |= ActivityTraceFlags.Recorded;
        }
        var entry = new Entry(
            sink,
            isKnown ? activity!.TraceId : ActivityTraceId.CreateRandom(),
            true,
            // ASP.NET Core does not say that it comes from a header, and it knows no activity then
            !isFirst && activity!.Parent == null,
            isFirst && !isDecided ? null : activity
        );
        var id = isKnown ? activity!.SpanId : ActivitySpanId.CreateRandom();
        Step.StartEntry(options, entry, id, isKnown ? activity!.ParentSpanId : default);
        return new RequestTrace(entry);
    }

    /// <summary>Starts a step that the work of the request belongs to until it ends.</summary>
    public Step Begin(StepOptions options)
    {
        var step = Step.Start(options, Volatile.Read(ref isLetGo) ? Step.None : entry.Root);
        lock (entry.Gate)
        {
            current = step;
        }
        return step;
    }

    public void End(Step? step, Failure? failure = null)
    {
        if (step == null)
        {
            return;
        }
        step.End(failure ?? TakeRefused(step));
        GoFrom(step);
    }

    /// <summary>Nothing more belongs to the step. Whoever knows how it went ends it.</summary>
    public void Stop(Step? step)
    {
        if (step != null)
        {
            step.Stop();
            GoFrom(step);
        }
    }

    private void GoFrom(Step step)
    {
        lock (entry.Gate)
        {
            if (current == step)
            {
                current = null;
            }
        }
    }

    /// <summary>The framework did not accept a field for the function that it was about to call.</summary>
    public void Refuse(string field)
    {
        lock (entry.Gate)
        {
            if (current != null)
            {
                refused = (current, field);
            }
        }
    }

    /// <summary>The framework caught what the function threw that runs now, and answers in a way of its own.</summary>
    public void Caught(Exception thrown)
    {
        lock (entry.Gate)
        {
            caught = current == null ? null : (current, thrown);
        }
        if (!Causes.IsDisconnected(thrown))
        {
            entry.Fail(Failure.Of(thrown));
        }
    }

    private Failure? TakeRefused(Step step)
    {
        string field;
        lock (entry.Gate)
        {
            if (caught is { } thrown && thrown.Step == step)
            {
                caught = null;
                return Failure.Of(thrown.Exception);
            }
            if (refused is not { } found || found.Step != step)
            {
                return null;
            }
            field = found.Field;
            refused = null;
        }
        step.Describe(Names.Invalid, field);
        return Failure.Refused(field);
    }

    public Entry Entry => entry;

    /// <summary>What runs now, or nothing while the framework itself works.</summary>
    public Step? Current
    {
        get
        {
            lock (entry.Gate)
            {
                return current;
            }
        }
    }

    /// <summary>Says why the request failed, for something that no step may have seen.</summary>
    public void Fail(Failure failure) => entry.Fail(failure);

    /// <summary>The app has accepted a connection, such as a WebSocket, and the request goes on until that is closed.</summary>
    public void Accept() => entry.Decide(Outcome.Succeeded);

    /// <summary>Ends the request, and decides about every exception inside it. Only the first time counts.</summary>
    public void End(Answer answer)
    {
        if (Interlocked.Exchange(ref hasEnded, 1) != 0)
        {
            return;
        }
        var open = Step;
        if (open != Root)
        {
            End(open);
        }
        var outcome = answer.HasLeft ? Outcome.Abandoned : Outcomes.Of(answer.Status ?? 200);
        var hidden = entry.Hidden;
        if (outcome == Outcome.Succeeded && hidden != null)
        {
            outcome = Outcome.Failed;
        }
        entry.End(outcome);
        // After the steps, because the deepest one that failed says the most
        foreach (var failure in new[] { entry.Reported, hidden })
        {
            if (failure != null)
            {
                var (problem, exception) = failure.Judge(Root, outcome);
                Root.Mark(problem, exception);
            }
        }
        Describe(answer);
        if (answer.Start is { } start)
        {
            DescribeStart(start, answer.Method);
        }
        if (outcome == Outcome.Failed)
        {
            Root.Mark(new Problem("", "", true), null);
        }
        Root.End();
    }

    /// <summary>Nothing that runs from now on belongs to the request.</summary>
    public void LetGo()
    {
        lock (entry.Gate)
        {
            isLetGo = true;
        }
    }

    private void Describe(Answer answer)
    {
        if (answer.Route != null)
        {
            Root.Rename(entry.Name ?? $"{answer.Method} {answer.Route}");
            Root.Describe(Names.Route, answer.Route);
        }
        // Nobody got what the app made for a caller who was gone
        if (!answer.HasLeft)
        {
            Root.Describe(Names.Status, answer.Status);
            Root.Describe(Names.ResponseSize, answer.Size);
        }
    }

    private void DescribeStart(Beginning start, string method)
    {
        var end = entry.Clock.Now;
        Root.Stop(end);
        Root.Describe(
            Names.Answered,
            OpenEnded.AnsweredMs(
                method,
                start.Status,
                start.ContentType,
                Passed(start.HeadersAt),
                Passed(start.FirstPartAt),
                (end - Root.StartedAt) / 1e6
            )
        );

        double? Passed(long? at) => (at - Root.StartedAt) / 1e6;
    }

    /// <summary>What says when an answer began that goes on until someone ends it.</summary>
    /// <param name="Status">The one of an accepted connection is 101, also where HTTP/2 says it with a 200.</param>
    /// <param name="HeadersAt">When they left the app, on the clock of the request. Nothing when they never did.</param>
    /// <param name="FirstPartAt">The same for the first part of the body that was not empty.</param>
    public sealed record Beginning(int Status, string? ContentType, long? HeadersAt, long? FirstPartAt);

    /// <summary>What the app made of a request.</summary>
    /// <param name="Route">
    /// The pattern, such as <c>/orders/{id}</c>. Without it every ID would become its own route.
    /// </param>
    /// <param name="Status">Nothing for a request that only waits for something.</param>
    /// <param name="Size">Of the body, or nothing when it is not known.</param>
    /// <param name="HasLeft">The caller did not wait for the answer.</param>
    /// <param name="Start">Nothing for a request that only waits for something.</param>
    public sealed record Answer(
        string Method,
        string? Route,
        int? Status,
        long? Size,
        bool HasLeft,
        Beginning? Start = null
    );
}
