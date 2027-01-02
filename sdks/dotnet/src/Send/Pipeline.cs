using System.Diagnostics;
using System.IO.Compression;
using KhonLabs.VittasSdk.Core;

namespace KhonLabs.VittasSdk.Send;

/// <summary>Sends everything that the SDK measures. The app never waits for it.</summary>
/// <remarks>
/// One thread packs, one sends, and one reads the metrics, because that calls code of the app. They are threads of their
/// own, so an app that has used up its thread pool can still say so over the connection that is open. .NET needs the pool
/// to open a new one, and until then the data waits.
/// <c>formal/Pipeline.tla</c> has how they wake each other up, and what was proven about that.
/// </remarks>
internal sealed class Pipeline
{
    /// <summary>The first trace should show up as soon as the user tries a request.</summary>
    private static readonly TimeSpan PackInterval = TimeSpan.FromSeconds(1);

    /// <summary>
    /// So many are packed right away, and sent together. Sending costs more than packing, so an app that is busy should
    /// not do it more often than this.
    /// </summary>
    private const int Many = 2_048;

    /// <summary>The same for about how many letters they have.</summary>
    private const long Heavy = 2 * 1024 * 1024;

    /// <summary>
    /// Vittas takes at most 16 MB at a time, before they are compressed. Letters do not say how large a batch is, because
    /// one can have three bytes.
    /// </summary>
    private const int MaxBody = 4 * 1024 * 1024;

    /// <summary>Often enough to see a short peak, and rare enough to cost nothing.</summary>
    private static readonly TimeSpan MetricsInterval = TimeSpan.FromSeconds(30);

    /// <summary>How much longer the app may take to exit in order to send the last data.</summary>
    private static readonly TimeSpan FlushTimeout = TimeSpan.FromSeconds(2);

    /// <summary>
    /// Most restarts of Vittas take a moment. Later tries come less often, but an app still notices soon that it is back.
    /// </summary>
    private static readonly TimeSpan FirstRest = TimeSpan.FromSeconds(1);
    private static readonly TimeSpan LongestRest = TimeSpan.FromSeconds(5);

    private readonly object gate = new();
    private readonly Settings settings;
    private readonly IReadOnlyList<KeyValuePair<string, object>> app;
    private readonly Func<IReadOnlyList<IItem>> readMetrics;
    private readonly Action lookAtProcess;
    private readonly Receiver receiver;
    private readonly Connection connection;
    private readonly Lane[] lanes;

    /// <summary>When each lane may try again.</summary>
    private readonly long[] rests;

    /// <summary>Which lane was served last, so each gets its turn.</summary>
    private int last;
    private bool isAskedToPack;
    private long asksForMetrics;
    private long readsOfMetrics;
    private bool hasGivenUp;

    /// <summary>
    /// Only the thread that packs uses these. They are the same ones each time, because the collector would only free
    /// blocks of this size after they had filled the memory of a small container.
    /// </summary>
    private readonly Protobuf packed = new();
    private readonly MemoryStream compressed = new();

    /// <param name="readMetrics">Gives every metric as it is now.</param>
    /// <param name="lookAtProcess">Called every second.</param>
    public Pipeline(
        Settings settings,
        IReadOnlyList<KeyValuePair<string, object>> app,
        Func<IReadOnlyList<IItem>> readMetrics,
        Action lookAtProcess
    )
    {
        this.settings = settings;
        this.app = app;
        this.readMetrics = readMetrics;
        this.lookAtProcess = lookAtProcess;
        receiver = new Receiver(settings);
        connection = new Connection(
            // Without the name and password that an address can have
            $"{settings.EndpointOf(Signal.Traces).Scheme}://{settings.EndpointOf(Signal.Traces).Authority}",
            Safely.Warn
        );
        lanes = [.. Enum.GetValues<Signal>().Select(signal => new Lane(gate, signal, Limits.Usual))];
        rests = new long[lanes.Length];
    }

    public void Start()
    {
        Start("vittas-pack", PackNext);
        Start("vittas-send", SendNext);
        if (settings.SendsMetrics)
        {
            Start("vittas-metrics", ReadNextMetrics);
        }
    }

    private static void Start(string name, Action work)
    {
        var thread = new Thread(() =>
        {
            while (true)
            {
                try
                {
                    // Whatever goes wrong this time, the next one is a new chance
                    work();
                }
                catch (Exception mistake)
                {
                    Safely.Report(mistake);
                    Thread.Sleep(FirstRest);
                }
            }
        })
        {
            Name = name,
            IsBackground = true,
        };
        // Without the context of whoever starts it, which can hold a request
        thread.UnsafeStart();
    }

    public void Add(Signal signal, IItem item, bool isEssential = false)
    {
        var lane = lanes[(int)signal];
        lane.Add(item, isEssential);
        if (lane.Collected >= Many || lane.Weight >= Heavy)
        {
            AskToPack();
        }
    }

    private void AskToPack()
    {
        lock (gate)
        {
            if (!isAskedToPack)
            {
                isAskedToPack = true;
                Monitor.PulseAll(gate);
            }
        }
    }

    private void PackNext()
    {
        lock (gate)
        {
            if (!isAskedToPack)
            {
                Monitor.Wait(gate, PackInterval);
            }
            isAskedToPack = false;
        }
        foreach (var lane in lanes)
        {
            Pack(lane);
        }
    }

    private void Pack(Lane lane)
    {
        var items = lane.Take();
        for (int start = 0, count; start < items.Count; start += count)
        {
            count = CountOfBatch(items, start);
            Pack(lane, items, start, count);
        }
        lock (gate)
        {
            Monitor.PulseAll(gate);
        }
    }

    /// <summary>Those that are too large together go in halves.</summary>
    private void Pack(Lane lane, IReadOnlyList<IItem> items, int start, int count)
    {
        ReadOnlyMemory<byte>? bytes = null;
        var isTooLarge = false;
        try
        {
            Otlp.Pack(packed, app, items.Skip(start).Take(count));
            isTooLarge = packed.Written.Length > MaxBody && count > 1;
            bytes = isTooLarge ? null : Compress();
        }
        catch (Exception mistake)
        {
            Safely.Report(mistake);
        }
        if (isTooLarge)
        {
            var half = count / 2;
            Pack(lane, items, start, half);
            Pack(lane, items, start + half, count - half);
            return;
        }
        lane.Post(count, bytes);
    }

    private static int CountOfBatch(IReadOnlyList<IItem> items, int start)
    {
        var count = 1;
        for (long weight = items[start].Weight; count < Many && start + count < items.Count; count++)
        {
            weight += items[start + count].Weight;
            if (weight > Heavy)
            {
                break;
            }
        }
        return count;
    }

    /// <summary>Takes a third of the time of the usual level, for a batch that is a little larger.</summary>
    private ReadOnlyMemory<byte> Compress()
    {
        compressed.SetLength(0);
        using (var output = new GZipStream(compressed, CompressionLevel.Fastest, true))
        {
            output.Write(packed.Written);
        }
        return compressed.ToArray();
    }

    private void SendNext()
    {
        var lane = WaitForWork();
        var batch = lane.First()!;
        var failures = connection.FailuresOf(lane.Signal);
        var reply = receiver.Send(lane.Signal, batch.Bytes, failures);
        connection.HasDropped(lanes.Sum(each => each.TakeDropped()));
        if (connection.Answered(lane.Signal, reply.Status, reply.Reason))
        {
            rests[(int)lane.Signal] = Stopwatch.GetTimestamp() + Ticks(RestAfter(failures, reply));
        }
        else
        {
            lane.Settle();
        }
        lock (gate)
        {
            hasGivenUp = false;
            // Someone who flushes may wait for this, or does not have to wait for a receiver that is away
            Monitor.PulseAll(gate);
        }
    }

    /// <summary>Waits until a lane has a batch and may send it.</summary>
    private Lane WaitForWork()
    {
        lock (gate)
        {
            while (true)
            {
                var now = Stopwatch.GetTimestamp();
                var soonest = long.MaxValue;
                for (var step = 1; step <= lanes.Length; step++)
                {
                    var index = (last + step) % lanes.Length;
                    if (lanes[index].First() == null)
                    {
                        continue;
                    }
                    if (rests[index] <= now)
                    {
                        last = index;
                        return lanes[index];
                    }
                    soonest = Math.Min(soonest, rests[index]);
                }
                Monitor.Wait(
                    gate,
                    soonest == long.MaxValue
                        ? Timeout.InfiniteTimeSpan
                        // One more, because a rest of less than a millisecond would be none
                        : Stopwatch.GetElapsedTime(now, soonest) + TimeSpan.FromMilliseconds(1)
                );
            }
        }
    }

    private static long Ticks(TimeSpan time) => (long)(time.TotalSeconds * Stopwatch.Frequency);

    private static TimeSpan RestAfter(int failures, Reply reply)
    {
        var rest = FirstRest * Math.Pow(2, Math.Min(failures, 10));
        rest = rest < LongestRest ? rest : LongestRest;
        return rest > reply.Rest ? rest : reply.Rest;
    }

    private void ReadNextMetrics()
    {
        long ask;
        var end = Stopwatch.GetTimestamp() + Ticks(MetricsInterval);
        while (!IsTimeForMetrics(end, out ask))
        {
            lookAtProcess();
        }
        try
        {
            var lane = lanes[(int)Signal.Metrics];
            foreach (var metric in readMetrics())
            {
                lane.Add(metric);
            }
        }
        finally
        {
            lock (gate)
            {
                readsOfMetrics = ask;
                Monitor.PulseAll(gate);
            }
        }
    }

    /// <summary>Waits for a second, or until someone asks.</summary>
    private bool IsTimeForMetrics(long end, out long ask)
    {
        lock (gate)
        {
            var second = Stopwatch.GetTimestamp() + Stopwatch.Frequency;
            WaitUntil(() => asksForMetrics > readsOfMetrics, second);
            ask = asksForMetrics;
            return ask > readsOfMetrics || Left(end) == TimeSpan.Zero;
        }
    }

    private static TimeSpan Left(long end)
    {
        var now = Stopwatch.GetTimestamp();
        return now >= end ? TimeSpan.Zero : Stopwatch.GetElapsedTime(now, end) + TimeSpan.FromMilliseconds(1);
    }

    /// <summary>
    /// Waits until Vittas has everything that was measured before this call, or is known to be away, or two seconds have
    /// passed.
    /// </summary>
    /// <returns>Whether all of it is over.</returns>
    public bool Flush()
    {
        var end = Stopwatch.GetTimestamp() + Ticks(FlushTimeout);
        lock (gate)
        {
            if (settings.SendsMetrics)
            {
                var ask = ++asksForMetrics;
                Monitor.PulseAll(gate);
                // A gauge of the app that hangs must not keep the rest from being sent
                var half = Stopwatch.GetTimestamp() + Ticks(FlushTimeout / 2);
                WaitUntil(() => readsOfMetrics >= ask, half);
            }
            var goals = lanes.Select(lane => lane.Accepted).ToArray();
            isAskedToPack = true;
            Monitor.PulseAll(gate);
            hasGivenUp = !WaitUntil(
                () => lanes.All(lane => IsOver(lane, goals) || connection.IsAway(lane.Signal)),
                end
            );
            return lanes.All(lane => IsOver(lane, goals));
        }
    }

    /// <summary>
    /// The last flush took all of its time and Vittas has not answered anything since. An app that ends should not wait
    /// for that twice.
    /// </summary>
    public bool HasGivenUp
    {
        get
        {
            lock (gate)
            {
                return hasGivenUp;
            }
        }
    }

    private static bool IsOver(Lane lane, long[] goals) => lane.Settled >= goals[(int)lane.Signal];

    private bool WaitUntil(Func<bool> isTrue, long end)
    {
        while (!isTrue())
        {
            var left = Left(end);
            if (left == TimeSpan.Zero)
            {
                return false;
            }
            Monitor.Wait(gate, left);
        }
        return true;
    }
}
