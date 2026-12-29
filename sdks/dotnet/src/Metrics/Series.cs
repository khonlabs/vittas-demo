using System.Diagnostics;
using KhonLabs.VittasSdk.Core;
using KhonLabs.VittasSdk.Send;

namespace KhonLabs.VittasSdk.Metrics;

/// <summary>What a metric is.</summary>
internal enum MetricKind
{
    /// <summary>Only goes up.</summary>
    Counter,

    /// <summary>Goes up and down.</summary>
    Level,
    Histogram,

    /// <summary>A value of right now, which nobody can add up.</summary>
    Gauge,
}

/// <summary>A measurement with the step that took it, so a slow one leads to its request.</summary>
internal sealed record Exemplar(double Value, long At, ActivityTraceId TraceId, ActivitySpanId SpanId);

/// <summary>Everything measured with the same attributes since the app started.</summary>
/// <remarks>The lock of <see cref="Meters"/> guards it.</remarks>
internal sealed class Series(IReadOnlyList<KeyValuePair<string, object>> attributes)
{
    /// <summary>
    /// Every value goes into a bucket whose end is 9% above its start, which is as exact as anyone needs. That fits
    /// values of every size, so nobody has to choose buckets.
    /// </summary>
    private const int Scale = 3;

    /// <summary>The highest are kept, because they are what people look for.</summary>
    private const int MaxExemplars = 4;

    private readonly long startedAt = Clock.NanosecondsOf(DateTime.UtcNow);
    private readonly SortedDictionary<int, long> above = [];
    private readonly SortedDictionary<int, long> below = [];
    private readonly List<Exemplar> exemplars = [];
    private double sum;
    private double lowest = double.PositiveInfinity;
    private double highest = double.NegativeInfinity;
    private long count;
    private long zeros;

    /// <summary>Has nothing to say until someone has measured something.</summary>
    public bool IsEmpty => count == 0;

    public void Add(double value, Step step)
    {
        sum += value;
        count++;
        Remember(value, step);
    }

    public void Set(double value)
    {
        sum = value;
        count++;
    }

    public void Record(double value, Step step)
    {
        Add(value, step);
        lowest = Math.Min(lowest, value);
        highest = Math.Max(highest, value);
        if (value == 0)
        {
            zeros++;
            return;
        }
        var buckets = value > 0 ? above : below;
        var bucket = BucketOf(Math.Abs(value));
        buckets[bucket] = buckets.GetValueOrDefault(bucket) + 1;
    }

    /// <summary>The start of a bucket belongs to the one before it.</summary>
    public static int BucketOf(double value) => (int)Math.Ceiling(Math.Log2(value) * (1 << Scale)) - 1;

    private void Remember(double value, Step step)
    {
        if (step.Entry == null)
        {
            return;
        }
        if (exemplars.Count == MaxExemplars)
        {
            var least = exemplars.MinBy(exemplar => exemplar.Value)!;
            if (least.Value >= value)
            {
                return;
            }
            exemplars.Remove(least);
        }
        exemplars.Add(new(value, Clock.NanosecondsOf(DateTime.UtcNow), step.Entry.TraceId, step.Id));
    }

    /// <summary>Gives what is known now. Exemplars are only told once.</summary>
    public Point Read()
    {
        var point = new Point(
            attributes,
            startedAt,
            Clock.NanosecondsOf(DateTime.UtcNow),
            sum,
            count,
            zeros,
            lowest,
            highest,
            Buckets.Of(above),
            Buckets.Of(below),
            [.. exemplars]
        );
        exemplars.Clear();
        return point;
    }

    /// <summary>How many values each bucket has, from the first one that has any to the last.</summary>
    internal sealed record Buckets(int First, long[] Counts)
    {
        public static Buckets Of(SortedDictionary<int, long> known)
        {
            if (known.Count == 0)
            {
                return new Buckets(0, []);
            }
            var first = known.Keys.First();
            var counts = new long[known.Keys.Last() - first + 1];
            foreach (var (bucket, count) in known)
            {
                counts[bucket - first] = count;
            }
            return new Buckets(first, counts);
        }

        public void Write(Protobuf output)
        {
            output.Signed(1, First);
            output.Numbers(2, Counts);
        }
    }

    /// <summary>One series at one moment.</summary>
    internal sealed record Point(
        IReadOnlyList<KeyValuePair<string, object>> Attributes,
        long StartedAt,
        long At,
        double Sum,
        long Count,
        long Zeros,
        double Lowest,
        double Highest,
        Buckets Above,
        Buckets Below,
        Exemplar[] Exemplars
    )
    {
        public void WriteNumber(Protobuf output)
        {
            output.Fixed(2, StartedAt);
            output.Fixed(3, At);
            output.Real(4, Sum);
            WriteExemplars(output, 5);
            Otlp.Attributes(output, 7, Attributes);
        }

        public void WriteHistogram(Protobuf output)
        {
            Otlp.Attributes(output, 1, Attributes);
            output.Fixed(2, StartedAt);
            output.Fixed(3, At);
            output.Fixed(4, Count);
            output.Real(5, Sum);
            output.Signed(6, Scale);
            output.Fixed(7, Zeros);
            output.Message(8, () => Above.Write(output));
            output.Message(9, () => Below.Write(output));
            WriteExemplars(output, 11);
            output.Real(12, Lowest);
            output.Real(13, Highest);
        }

        private void WriteExemplars(Protobuf output, int field)
        {
            foreach (var exemplar in Exemplars)
            {
                output.Message(
                    field,
                    () =>
                    {
                        output.Fixed(2, exemplar.At);
                        output.Real(3, exemplar.Value);
                        Otlp.Ids(output, 5, 4, exemplar.TraceId, exemplar.SpanId);
                    }
                );
            }
        }
    }
}
