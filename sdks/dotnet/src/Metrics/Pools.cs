using System.Collections.Concurrent;
using System.Data.Common;
using System.Diagnostics.Metrics;

namespace KhonLabs.VittasSdk.Metrics;

/// <summary>
/// A query that waits for a free connection looks slow, although the database never saw it. These two gauges tell the
/// difference. Npgsql and MySqlConnector tell how their pools are doing.
/// </summary>
internal static class Pools
{
    private const string PoolName = "db.client.connection.pool.name";
    private const string StateName = "db.client.connection.state";

    private static readonly ConcurrentDictionary<string, Pool> Known = [];
    private static MeterListener? listener;

    private enum Meaning
    {
        Used,
        Waiting,
    }

    private sealed class Pool
    {
        private readonly Average averageUsed = new();
        private readonly Average averageWaiting = new();
        public double Used;
        public double Waiting;

        /// <summary>Whoever starts to listen late has missed connections that are given back later.</summary>
        public void Look()
        {
            averageUsed.Add(Math.Max(Volatile.Read(ref Used), 0));
            averageWaiting.Add(Math.Max(Volatile.Read(ref Waiting), 0));
        }

        public double NextUsed => averageUsed.Next() ?? 0;
        public double NextWaiting => averageWaiting.Next() ?? 0;
    }

    public static void Start()
    {
        if (listener != null)
        {
            return;
        }
        listener = new MeterListener
        {
            InstrumentPublished = (instrument, listening) =>
            {
                if (instrument.Meter.Name is "Npgsql" or "MySqlConnector" && MeaningOf(instrument.Name) is { } meaning)
                {
                    listening.EnableMeasurementEvents(instrument, meaning);
                }
            },
        };
        listener.SetMeasurementEventCallback<int>(Hear);
        listener.Start();
        Meters.WatchAll(
            "db.client.connection.count",
            "{connection}",
            "Busy with a query or a transaction",
            () => Known.Select(pool => (pool.Value.NextUsed, Tags(pool.Key, new KeyValuePair<string, object?>(StateName, "used"))))
        );
        Meters.WatchAll(
            "db.client.connection.pending_requests",
            "{request}",
            "Queries that wait until one is free",
            () => Known.Select(pool => (pool.Value.NextWaiting, Tags(pool.Key)))
        );
    }

    private static KeyValuePair<string, object?>[] Tags(string pool, params KeyValuePair<string, object?>[] others) =>
        [new(PoolName, pool), .. others];

    /// <summary>The names have changed with the conventions of OpenTelemetry, and both are in use.</summary>
    private static Meaning? MeaningOf(string name) =>
        name switch
        {
            "db.client.connection.count" or "db.client.connections.usage" => Meaning.Used,
            "db.client.connection.npgsql.pending_requests" or "db.client.connections.pending_requests" =>
                Meaning.Waiting,
            _ => null,
        };

    private static void Hear(
        Instrument from,
        int value,
        ReadOnlySpan<KeyValuePair<string, object?>> tags,
        object? state
    )
    {
        var name = "";
        foreach (var (tag, its) in tags)
        {
            switch (tag)
            {
                case PoolName or "pool.name":
                    name = its?.ToString() ?? "";
                    break;
                case StateName or "state" when its as string != "used":
                    return;
            }
        }
        var pool = Known.GetOrAdd(NameOf(name), _ => new Pool());
        ref var place = ref state is Meaning.Used ? ref pool.Used : ref pool.Waiting;
        lock (pool)
        {
            place = from.IsObservable ? value : place + value;
        }
    }

    private static readonly ConcurrentDictionary<string, string> Names = [];

    private static string NameOf(string given) => Names.GetOrAdd(given, Shorten);

    /// <summary>A pool without a name of its own is called like its whole connection string.</summary>
    private static string Shorten(string given)
    {
        if (!given.Contains('='))
        {
            return given.Length == 0 ? "default" : given;
        }
        try
        {
            var parts = new DbConnectionStringBuilder { ConnectionString = given };
            var host = Part(parts, "Host", "Server");
            var database = Part(parts, "Database");
            return string.Join('/', new[] { host, database }.Where(part => part.Length > 0));
        }
        catch (ArgumentException)
        {
            // It can have a secret anywhere
            return "default";
        }
    }

    private static string Part(DbConnectionStringBuilder parts, params string[] names) =>
        names.Select(name => parts.TryGetValue(name, out var value) ? value?.ToString() : null).FirstOrDefault(value => value != null)
        ?? "";

    /// <summary>Called every second.</summary>
    public static void Look()
    {
        listener?.RecordObservableInstruments();
        foreach (var pool in Known.Values)
        {
            pool.Look();
        }
    }
}
