using System.Diagnostics;

namespace KhonLabs.VittasSdk.Core;

/// <summary>
/// Times in nanoseconds since 1970. All of one request come from the same start, so a clock that the machine corrects in
/// the middle cannot make a step end before it began.
/// </summary>
internal readonly struct Clock
{
    private readonly long start;
    private readonly long ticks;

    private Clock(long start, long ticks)
    {
        this.start = start;
        this.ticks = ticks;
    }

    public static Clock Start() => new(NanosecondsOf(DateTime.UtcNow), Stopwatch.GetTimestamp());

    public long Now => start + (long)Stopwatch.GetElapsedTime(ticks).TotalNanoseconds;

    public static long NanosecondsOf(DateTime time) =>
        (time.ToUniversalTime() - DateTime.UnixEpoch).Ticks * TimeSpan.NanosecondsPerTick;
}
