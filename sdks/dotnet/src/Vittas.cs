using System.Diagnostics;
using KhonLabs.VittasSdk.Core;
using KhonLabs.VittasSdk.Libraries;
using KhonLabs.VittasSdk.Metrics;
using KhonLabs.VittasSdk.Send;

namespace KhonLabs;

/// <summary>
/// What an app can tell Vittas besides what is measured by itself. Without an API key, all of it only runs the work that it
/// is given.
/// </summary>
public static class Vittas
{
    /// <summary>
    /// Runs work as a step of the current request or job. Outside of one, the work runs as if this were not there.
    /// </summary>
    /// <param name="name">Such as <c>price order</c>. The same for every call, so without IDs in it.</param>
    /// <param name="work">Can also give a task, and then the step lasts until that is over.</param>
    [StackTraceHidden]
    public static T Trace<T>(string name, Func<T> work)
    {
        ArgumentNullException.ThrowIfNull(name);
        ArgumentNullException.ThrowIfNull(work);
        var step = Safely.Get(
            () => Work.CanFollow<T>() ? Step.Start(new StepOptions(name, Layer.Provider, "Vittas.Trace")) : Step.None,
            Step.None
        );
        return step == Step.None ? work() : Work.Run(step, work, thrown => step.End(thrown));
    }

    /// <inheritdoc cref="Trace{T}(string, Func{T})"/>
    [StackTraceHidden]
    public static void Trace(string name, Action work)
    {
        ArgumentNullException.ThrowIfNull(work);
        Trace<object?>(name, () => Done(work));
    }

    /// <summary>
    /// Runs work that no request waits for, such as a message of a queue or a run of a schedule. It gets a trace of its
    /// own.
    /// </summary>
    /// <param name="name">Such as <c>send receipts</c>. The same for every run, so without IDs in it.</param>
    /// <param name="work">Can also give a task, and then the job lasts until that is over.</param>
    /// <param name="headers">
    /// Those of the message that asked for the job, when whoever sent it added <see cref="Headers"/>. The job then goes on
    /// with that trace.
    /// </param>
    [StackTraceHidden]
    public static T Job<T>(string name, Func<T> work, IEnumerable<KeyValuePair<string, string>>? headers = null)
    {
        ArgumentNullException.ThrowIfNull(name);
        ArgumentNullException.ThrowIfNull(work);
        return VittasSdk.Core.Job.Run(Sdk.Running, "Vittas.Job", name, header => ValueOf(headers, header), work);
    }

    /// <inheritdoc cref="Job{T}(string, Func{T}, IEnumerable{KeyValuePair{string, string}})"/>
    [StackTraceHidden]
    public static void Job(string name, Action work, IEnumerable<KeyValuePair<string, string>>? headers = null)
    {
        ArgumentNullException.ThrowIfNull(work);
        Job<object?>(name, () => Done(work), headers);
    }

    private static string? ValueOf(IEnumerable<KeyValuePair<string, string>>? headers, string name) =>
        headers?.FirstOrDefault(header => header.Key.Equals(name, StringComparison.OrdinalIgnoreCase)).Value;

    [StackTraceHidden]
    private static object? Done(Action work)
    {
        work();
        return null;
    }

    /// <summary>
    /// What to send along with a message, so that whoever handles it goes on with this trace. Requests of
    /// <c>HttpClient</c> do so by themselves.
    /// </summary>
    public static IReadOnlyDictionary<string, string> Headers() =>
        Safely.Get(Propagation.Headers, []);

    /// <summary>
    /// Says that the current request or job went wrong although it goes on, such as in a <c>catch</c> that answers with
    /// something else.
    /// </summary>
    public static void RecordError(Exception error)
    {
        ArgumentNullException.ThrowIfNull(error);
        Safely.Run(() => Place.Step.Entry?.Report(Failure.Of(error)));
    }

    /// <summary>
    /// Makes a step of each command that a connection of StackExchange.Redis sends. Call it once, where the app connects.
    /// </summary>
    /// <param name="connection">What <c>ConnectionMultiplexer.Connect</c> gives.</param>
    /// <returns>The same connection.</returns>
    public static T TraceRedis<T>(T connection)
        where T : class
    {
        ArgumentNullException.ThrowIfNull(connection);
        Safely.Run(() =>
        {
            if (RedisSteps.Measure(connection) is { } problem)
            {
                Safely.Warn($"The commands of Redis will be no steps, because {problem}");
            }
        });
        return connection;
    }

    /// <summary>
    /// Makes a metric that only goes up, such as the number of orders. Keep it in a static field.
    /// </summary>
    /// <param name="name">Such as <c>orders.created</c>.</param>
    /// <param name="unit">Such as <c>{order}</c> or <c>By</c>.</param>
    /// <param name="description">What it counts, in a few words.</param>
    public static VittasCounter Counter(string name, string? unit = null, string? description = null) =>
        new(Meters.Make(Names.Scope, name, MetricKind.Counter, unit, description));

    /// <summary>
    /// Makes a metric of values that differ, such as how long an email takes. Keep it in a static field.
    /// </summary>
    /// <inheritdoc cref="Counter"/>
    public static VittasHistogram Histogram(string name, string? unit = null, string? description = null) =>
        new(Meters.Make(Names.Scope, name, MetricKind.Histogram, unit, description));

    /// <summary>Reads a value whenever metrics are sent, such as the length of a queue.</summary>
    /// <param name="read">Called every 30 seconds, on a thread of its own.</param>
    /// <inheritdoc cref="Counter"/>
    public static void Gauge(string name, Func<double> read, string? unit = null, string? description = null)
    {
        ArgumentNullException.ThrowIfNull(read);
        var hasFailed = false;
        Meters.Watch(
            name,
            unit,
            description,
            () =>
            {
                try
                {
                    return read();
                }
                catch (Exception thrown)
                {
                    if (!hasFailed)
                    {
                        hasFailed = true;
                        Safely.Warn($"The gauge {name} has no value, because reading it failed: {thrown.Message}");
                    }
                    return null;
                }
            }
        );
    }

    /// <summary>
    /// Sends everything that was measured until now. An app that runs all the time needs this only when something ends it
    /// without a chance to stop. Takes at most two seconds.
    /// </summary>
    public static void Flush() => Sdk.Flush();
}
