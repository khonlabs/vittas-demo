using KhonLabs.VittasSdk.Metrics;

namespace KhonLabs;

/// <summary>Counts things, such as orders. Made by <see cref="Vittas.Counter"/>.</summary>
public sealed class VittasCounter
{
    private readonly Metric metric;

    internal VittasCounter(Metric metric) => this.metric = metric;

    /// <summary>Adds to the total. Each set of attributes has a total of its own.</summary>
    public void Add(double value = 1, params (string Name, object? Value)[] attributes) =>
        Meters.Measure(metric, value, Pairs.Of(attributes));
}

/// <summary>Collects values, such as how long things take. Made by <see cref="Vittas.Histogram"/>.</summary>
public sealed class VittasHistogram
{
    private readonly Metric metric;

    internal VittasHistogram(Metric metric) => this.metric = metric;

    /// <summary>Adds one value.</summary>
    public void Record(double value, params (string Name, object? Value)[] attributes) =>
        Meters.Measure(metric, value, Pairs.Of(attributes));
}

internal static class Pairs
{
    /// <summary>C# takes a single <c>null</c> for the whole list.</summary>
    public static IEnumerable<KeyValuePair<string, object?>> Of((string Name, object? Value)[]? attributes) =>
        (attributes ?? []).Select(attribute => new KeyValuePair<string, object?>(attribute.Name, attribute.Value));
}
