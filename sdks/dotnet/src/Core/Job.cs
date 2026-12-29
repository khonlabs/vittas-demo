using System.Diagnostics;

namespace KhonLabs.VittasSdk.Core;

/// <summary>Background work that no request waits for, such as a message of a queue or a run of a schedule.</summary>
internal static class Job
{
    /// <param name="header">Gives the value of a header of the message that asked for the job, or nothing.</param>
    [StackTraceHidden]
    public static T Run<T>(IStepSink? sink, string framework, string name, Func<string, string?> header, Func<T> work)
    {
        var step = sink == null ? Step.None : Safely.Get(() => Start(sink, framework, name, header), Step.None);
        return step == Step.None ? work() : Work.Run(step, work, thrown => Safely.Run(() => Finish(step, thrown == null ? null : Failure.Of(thrown))));
    }

    private static Step Start(IStepSink sink, string native, string name, Func<string, string?> header)
    {
        var (traceId, parentId) = Propagation.ReceiveQueued(header);
        var options = new StepOptions(name, Layer.Job, native);
        return Step.StartEntry(options, new Entry(sink, traceId), ActivitySpanId.CreateRandom(), parentId);
    }

    /// <param name="failure">What the job threw. It can also have said itself that something went wrong.</param>
    public static void Finish(Step step, Failure? failure)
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
            step.End(failure);
            entry.Decide(Outcome.Failed);
        }
    }
}
