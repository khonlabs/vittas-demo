using System.Collections.Concurrent;
using System.Diagnostics.Metrics;
using KhonLabs.VittasSdk.Core;
using KhonLabs.VittasSdk.Send;

namespace KhonLabs.VittasSdk.Metrics;

/// <summary>
/// Every metric of the process. An app often makes its own in static fields, which are set before anything else runs, so
/// they work from the moment that the SDK does.
/// </summary>
internal static class Meters
{
    private static readonly ConcurrentDictionary<(string Scope, string Name), Metric> Known = [];

    /// <summary>What is looked at right before metrics are sent.</summary>
    private static readonly ConcurrentDictionary<string, Action> Looks = [];

    /// <summary>What .NET asks the app for each time.</summary>
    private static readonly ConcurrentDictionary<Instrument, Metric> Observed = [];

    private static MeterListener? listener;

    private static bool IsOn => Sdk.Running is { Settings.SendsMetrics: true };

    public static Metric Make(string scope, string name, MetricKind kind, string? unit, string? description) =>
        Known.GetOrAdd((scope, name), _ => new Metric(scope, name, kind, unit ?? "", description ?? ""));

    public static void Measure(Metric metric, double value, IEnumerable<KeyValuePair<string, object?>> attributes)
    {
        if (IsOn)
        {
            Safely.Run(() => metric.Measure(value, attributes, false));
        }
    }

    /// <summary>A gauge that is read again each time. One with the same name takes the place of the earlier one.</summary>
    public static void Watch(string name, string? unit, string? description, Func<double?> read)
    {
        var gauge = Make(Names.Scope, name, MetricKind.Gauge, unit, description);
        Looks[name] = () =>
        {
            gauge.Clear();
            if (read() is { } value)
            {
                gauge.Measure(value, [], true);
            }
        };
    }

    /// <summary>Several gauges with the same name, told apart by their attributes.</summary>
    public static void WatchAll(
        string name,
        string unit,
        string description,
        Func<IEnumerable<(double Value, KeyValuePair<string, object?>[] Attributes)>> read
    )
    {
        var gauge = Make(Names.Scope, name, MetricKind.Gauge, unit, description);
        Looks[name] = () =>
        {
            gauge.Clear();
            foreach (var (value, attributes) in read())
            {
                gauge.Measure(value, attributes, true);
            }
        };
    }

    /// <summary>Does something right before metrics are sent.</summary>
    public static void Look(string name, Action look) => Looks[name] = look;

    /// <summary>Sends what the app or a library measures with a <c>Meter</c> of .NET.</summary>
    public static void Listen(IReadOnlyCollection<string> meters)
    {
        if (meters.Count == 0 || listener != null)
        {
            return;
        }
        var own = new MeterListener
        {
            InstrumentPublished = (instrument, listening) =>
            {
                if (meters.Contains(instrument.Meter.Name))
                {
                    var metric = MetricOf(instrument);
                    if (instrument.IsObservable)
                    {
                        Observed[instrument] = metric;
                    }
                    listening.EnableMeasurementEvents(instrument, metric);
                }
            },
            // The app has disposed its meter, so nobody measures this any more
            MeasurementsCompleted = (instrument, state) =>
            {
                if (Observed.TryRemove(instrument, out _) && state is Metric metric)
                {
                    metric.Clear();
                }
            },
        };
        own.SetMeasurementEventCallback<byte>((from, value, tags, state) => Hear(from, value, tags, state));
        own.SetMeasurementEventCallback<short>((from, value, tags, state) => Hear(from, value, tags, state));
        own.SetMeasurementEventCallback<int>((from, value, tags, state) => Hear(from, value, tags, state));
        own.SetMeasurementEventCallback<long>((from, value, tags, state) => Hear(from, value, tags, state));
        own.SetMeasurementEventCallback<float>((from, value, tags, state) => Hear(from, value, tags, state));
        own.SetMeasurementEventCallback<double>((from, value, tags, state) => Hear(from, value, tags, state));
        own.SetMeasurementEventCallback<decimal>((from, value, tags, state) => Hear(from, (double)value, tags, state));
        own.Start();
        listener = own;
    }

    private static Metric MetricOf(Instrument instrument)
    {
        // Its type is generic, and only its name says what it is
        var type = instrument.GetType().Name;
        var kind =
            type.Contains("UpDown", StringComparison.Ordinal) ? MetricKind.Level
            : type.Contains("Counter", StringComparison.Ordinal) ? MetricKind.Counter
            : type.Contains("Histogram", StringComparison.Ordinal) ? MetricKind.Histogram
            : MetricKind.Gauge;
        return Make(instrument.Meter.Name, instrument.Name, kind, instrument.Unit, instrument.Description);
    }

    private static void Hear(
        Instrument from,
        double value,
        ReadOnlySpan<KeyValuePair<string, object?>> tags,
        object? state
    )
    {
        if (state is not Metric metric || !IsOn)
        {
            return;
        }
        var attributes = tags.ToArray();
        Safely.Run(() => metric.Measure(value, attributes, from.IsObservable));
    }

    /// <summary>What changes too fast to be looked at only when metrics are sent.</summary>
    public static void LookAtProcess()
    {
        Safely.Run(ProcessMetrics.Look);
        Safely.Run(Pools.Look);
    }

    /// <summary>Looks at everything once more, and gives all metrics as they are now.</summary>
    public static IReadOnlyList<IItem> Read()
    {
        foreach (var look in Looks.Values)
        {
            Safely.Run(look);
        }
        foreach (var metric in Observed.Values)
        {
            // Whatever is not measured again is gone, such as a queue that was removed. A counter keeps its start
            if (metric.Kind != MetricKind.Counter)
            {
                metric.Clear();
            }
        }
        Safely.Run(() => listener?.RecordObservableInstruments());
        return [.. Known.Values.Select(metric => metric.Read()).OfType<IItem>()];
    }
}
