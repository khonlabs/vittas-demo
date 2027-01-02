using System.Diagnostics;

namespace KhonLabs.VittasSdk.Metrics;

/// <summary>
/// What a slow request cannot tell about itself, because the whole process is short of something. The names are those of
/// OpenTelemetry for .NET.
/// </summary>
internal static class ProcessMetrics
{
    private static readonly Average Waiting = new();
    private static readonly Average Threads = new();

    public static void Start()
    {
        Meters.Watch(
            "process.memory.usage",
            "By",
            "Memory that the process holds",
            () => Environment.WorkingSet
        );
        Meters.Watch(
            "dotnet.gc.last_collection.heap.size",
            "By",
            "Objects in the heap after memory was freed the last time",
            () => GC.GetGCMemoryInfo().HeapSizeBytes is > 0 and var size ? size : null
        );
        Meters.Watch(
            "process.cpu.utilization",
            "1",
            "Share of the processors that the app can use",
            new Processor().Next
        );
        Meters.Watch(
            "dotnet.thread_pool.thread.count",
            "{thread}",
            "Threads that run the work of the app",
            Threads.Next
        );
        Meters.Watch(
            "dotnet.thread_pool.queue.length",
            "{work_item}",
            "Work that waits until a thread is free",
            Waiting.Next
        );
        var pauses = Meters.Make(
            Core.Names.Scope,
            "dotnet.gc.pause.time",
            MetricKind.Counter,
            "s",
            "How long the app stood still to free memory"
        );
        Meters.Look("dotnet.gc.pause.time", () => pauses.Measure(GC.GetTotalPauseDuration().TotalSeconds, [], true));
    }

    /// <summary>Called every second.</summary>
    public static void Look()
    {
        Waiting.Add(ThreadPool.PendingWorkItemCount);
        Threads.Add(ThreadPool.ThreadCount);
    }

    private sealed class Processor
    {
        private TimeSpan used = Environment.CpuUsage.TotalTime;
        private long since = Stopwatch.GetTimestamp();

        /// <summary>The share since the last time. .NET counts the processors that the container may use.</summary>
        public double? Next()
        {
            var (usedNow, now) = (Environment.CpuUsage.TotalTime, Stopwatch.GetTimestamp());
            var passed = Stopwatch.GetElapsedTime(since, now);
            var share = (usedNow - used) / passed / Environment.ProcessorCount;
            (used, since) = (usedNow, now);
            return double.IsFinite(share) ? Math.Clamp(share, 0, 1) : null;
        }
    }
}
