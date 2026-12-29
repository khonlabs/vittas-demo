using KhonLabs.VittasSdk.Core;
using KhonLabs.VittasSdk.Send;

namespace KhonLabs.VittasSdk.Metrics;

/// <summary>Something that the app counts or measures, apart for each set of attributes.</summary>
internal sealed class Metric(string scope, string name, MetricKind kind, string unit, string description)
{
    /// <summary>
    /// An attribute with an ID in it would make a new series for each request. What comes after so many goes into one
    /// that says so, the way OpenTelemetry does it.
    /// </summary>
    private const int MaxSeries = 2_000;
    private static readonly KeyValuePair<string, object>[] Overflow = [new("otel.metric.overflow", true)];

    private readonly Dictionary<string, Series> known = [];

    public MetricKind Kind => kind;

    public void Measure(double value, IEnumerable<KeyValuePair<string, object?>> attributes, bool isTotal)
    {
        // One of these would spoil the sum for good
        if (!double.IsFinite(value) || kind == MetricKind.Counter && value < 0)
        {
            return;
        }
        var step = Place.Step;
        var pairs = Sorted(attributes);
        lock (known)
        {
            var series = SeriesOf(pairs);
            switch (kind)
            {
                case MetricKind.Histogram:
                    series.Record(value, step);
                    break;
                case MetricKind.Gauge:
                    series.Set(value);
                    break;
                default:
                    if (isTotal)
                    {
                        series.Set(value);
                    }
                    else
                    {
                        series.Add(value, step);
                    }
                    break;
            }
        }
        // It is worth showing, however short it was
        step.Keep();
    }

    private static List<KeyValuePair<string, object>> Sorted(IEnumerable<KeyValuePair<string, object?>> attributes)
    {
        var pairs = new List<KeyValuePair<string, object>>();
        foreach (var (name, value) in attributes)
        {
            pairs.Add(new(name, value is bool or int or long or double ? value : Otlp.TextOf(value)));
        }
        pairs.Sort((one, other) => string.CompareOrdinal(one.Key, other.Key));
        return pairs;
    }

    private Series SeriesOf(IReadOnlyList<KeyValuePair<string, object>> attributes)
    {
        var id = IdOf(attributes);
        if (known.TryGetValue(id, out var series))
        {
            return series;
        }
        if (known.Count >= MaxSeries)
        {
            attributes = Overflow;
            id = "";
            if (known.TryGetValue(id, out series))
            {
                return series;
            }
        }
        return known[id] = new Series(attributes);
    }

    /// <summary>The length of each part is in front of it, so no value can look like the next name.</summary>
    private static string IdOf(IReadOnlyList<KeyValuePair<string, object>> attributes) =>
        attributes.Count == 0
            ? "none"
            : string.Concat(
                attributes.Select(pair =>
                {
                    var value = Otlp.TextOf(pair.Value);
                    return $"{pair.Key.Length}:{pair.Key}{value.Length}:{value}";
                })
            );

    /// <summary>Forgets values that may be gone the next time, such as those of a queue that the app has removed.</summary>
    public void Clear()
    {
        lock (known)
        {
            known.Clear();
        }
    }

    /// <summary>Gives what is known now, or nothing when nobody has measured anything.</summary>
    public IItem? Read()
    {
        lock (known)
        {
            var points = known.Values.Where(series => !series.IsEmpty).Select(series => series.Read()).ToArray();
            return points.Length == 0 ? null : new Reading(scope, name, kind, unit, description, points);
        }
    }

    /// <summary>A metric at one moment.</summary>
    private sealed record Reading(
        string Scope,
        string Name,
        MetricKind Kind,
        string Unit,
        string Description,
        Series.Point[] Points
    ) : IItem
    {
        private const int Cumulative = 2;

        public int Weight => 200 * Points.Length;

        public void Write(Protobuf output)
        {
            output.Text(1, Name);
            output.Text(2, Description);
            output.Text(3, Unit);
            switch (Kind)
            {
                case MetricKind.Gauge:
                    output.Message(5, () => WriteNumbers(output));
                    break;
                case MetricKind.Histogram:
                    // One whose buckets grow with the values, so nobody has to say which ones to expect
                    output.Message(
                        10,
                        () =>
                        {
                            foreach (var point in Points)
                            {
                                output.Message(1, () => point.WriteHistogram(output));
                            }
                            output.Number(2, Cumulative);
                        }
                    );
                    break;
                default:
                    output.Message(
                        7,
                        () =>
                        {
                            WriteNumbers(output);
                            output.Number(2, Cumulative);
                            output.Number(3, Kind == MetricKind.Counter ? 1 : 0);
                        }
                    );
                    break;
            }
        }

        private void WriteNumbers(Protobuf output)
        {
            foreach (var point in Points)
            {
                output.Message(1, () => point.WriteNumber(output));
            }
        }
    }
}
