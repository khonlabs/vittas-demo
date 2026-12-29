using System.Diagnostics;
using System.Globalization;

namespace KhonLabs.VittasSdk.Core;

/// <summary>Carries a trace from one service to the next in the headers of what they send each other.</summary>
internal static class Propagation
{
    /// <summary>The name that every tool has agreed on.</summary>
    public const string Trace = "traceparent";

    /// <summary>When a message was sent, in milliseconds since 1970.</summary>
    private const string SentAt = "vittas-sent-at";

    /// <summary>
    /// A trace with a longer gap in the middle says little about either end, so the job gets a trace of its own.
    /// </summary>
    private static readonly TimeSpan MaxWait = TimeSpan.FromMinutes(1);

    /// <summary>Reads the headers of a message, which may have waited in a queue for a long time.</summary>
    /// <returns>A trace without a step in it when the message brings none.</returns>
    public static ActivityContext ReceiveQueued(Func<string, string?> header)
    {
        var isOld =
            long.TryParse(header(SentAt), NumberStyles.None, CultureInfo.InvariantCulture, out var sentAt)
            && DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - sentAt > MaxWait.TotalMilliseconds;
        return !isOld && ActivityContext.TryParse(header(Trace), null, out var parent)
            ? parent
            : new ActivityContext(ActivityTraceId.CreateRandom(), default, ActivityTraceFlags.Recorded);
    }

    public static string HeaderOf(Step step) =>
        $"00-{step.Entry!.TraceId}-{step.Id}-{(step.Entry.IsSampled ? "01" : "00")}";

    /// <summary>
    /// What a message has to carry so that whoever handles it continues the trace of the running code. Empty outside of a
    /// request or job.
    /// </summary>
    public static Dictionary<string, string> Headers()
    {
        var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var step = Place.Step;
        if (step != Step.None)
        {
            step.Keep();
            headers[Trace] = HeaderOf(step);
            headers[SentAt] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds().ToString(CultureInfo.InvariantCulture);
        }
        return headers;
    }
}
