using System.Diagnostics;

namespace KhonLabs.VittasSdk.Core;

/// <summary>Background work that no request waits for, such as a message of a queue or a run of a schedule.</summary>
internal static class Job
{
    /// <param name="header">Gives the value of a header of the message that asked for the job, or nothing.</param>
    [StackTraceHidden]
    public static T Run<T>(IStepSink? sink, string framework, string name, Func<string, string?> header, Func<T> work)
    {
        if (sink == null || !Work.CanFollow<T>())
        {
            return work();
        }
        var before = Activity.Current;
        try
        {
            var activity = OtherTelemetry.IsThere ? null : new Activity(name).SetIdFormat(ActivityIdFormat.W3C);
            var step = Safely.Get(() => Start(sink, framework, name, header, activity), Step.None);
            return step == Step.None
                ? work()
                : Work.Run(
                    step,
                    work,
                    thrown =>
                    {
                        Safely.Run(() => Finish(step, thrown == null ? null : Failure.Of(thrown)));
                        activity?.Stop();
                    }
                );
        }
        finally
        {
            if (Activity.Current != before)
            {
                Activity.Current = before;
            }
        }
    }

    /// <param name="activity">
    /// Becomes <c>Activity.Current</c>, because libraries that send messages or requests go on with the trace of that. An
    /// OpenTelemetry of the app would take it for one of its own, so there is none then.
    /// </param>
    public static Step Start(IStepSink sink, string native, string name, Func<string, string?> header, Activity? activity = null)
    {
        var parent = Propagation.ReceiveQueued(header);
        var around = OtherTelemetry.HasDecided(Activity.Current) ? Activity.Current : null;
        if (activity != null)
        {
            Activity.Current = null;
            if (parent.SpanId != default)
            {
                activity.SetParentId(parent.TraceId, parent.SpanId);
            }
            activity.ActivityTraceFlags = parent.TraceFlags;
            activity.Start();
        }
        var entry = new Entry(
            sink,
            activity?.TraceId ?? parent.TraceId,
            around?.Recorded ?? parent.TraceFlags.HasFlag(ActivityTraceFlags.Recorded),
            parent.SpanId != default
        );
        var options = new StepOptions(name, Layer.Job, native);
        return Step.StartEntry(options, entry, activity?.SpanId ?? ActivitySpanId.CreateRandom(), parent.SpanId);
    }

    /// <summary>How many apps of the process are stopping right now.</summary>
    private static int stopping;

    /// <summary>An app that stops cancels the jobs that still run, and each deploy would look like a new error.</summary>
    public static void HostsStop(int more) => Interlocked.Add(ref stopping, more);

    /// <param name="failure">What the job threw. It can also have said itself that something went wrong.</param>
    public static void Finish(Step step, Failure? failure, Outcome outcome = Outcome.Failed)
    {
        var entry = step.Entry!;
        failure ??= entry.Hidden ?? entry.Reported;
        if (failure == null)
        {
            entry.Decide(Outcome.Succeeded);
            step.End();
        }
        else
        {
            var isStopped = Volatile.Read(ref stopping) > 0 && failure.Thrown is OperationCanceledException;
            step.End(failure);
            entry.Decide(isStopped ? Outcome.Abandoned : outcome);
        }
    }
}
