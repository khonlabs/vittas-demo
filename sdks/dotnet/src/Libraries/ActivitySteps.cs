using System.Diagnostics;
using System.Globalization;
using System.Text.RegularExpressions;
using KhonLabs.VittasSdk.Core;
using KhonLabs.VittasSdk.GraphQL;
using KhonLabs.VittasSdk.Send;

namespace KhonLabs.VittasSdk.Libraries;

/// <summary>Turns activities, which many libraries make of their work, into steps and jobs.</summary>
/// <remarks>
/// A library only makes them when someone listens. So the app must not notice that someone does: an activity that is only
/// made for the SDK never becomes <c>Activity.Current</c>, where OpenTelemetry of the app would take it for its own.
/// </remarks>
internal static partial class ActivitySteps
{
    private const string Key = "vittas.step";
    private const string Thrown = "vittas.exception";

    /// <param name="Native">What people call the library.</param>
    /// <param name="IsAround">Other steps can happen inside its work.</param>
    /// <param name="IsJob">It starts work that no request waits for.</param>
    /// <param name="Alone">An activity that is around nothing, because the app goes on after the call that made it.</param>
    /// <param name="IsChained">It looks at <c>Activity.Current</c>, and tells about its work only when it finds its own there.</param>
    private sealed record Library(string Native, bool IsAround, bool IsJob, bool IsChained = false, string? Alone = null);

    private static readonly Dictionary<string, Library> Libraries = new()
    {
        ["Npgsql"] = new("Npgsql", false, false),
        ["MySqlConnector"] = new("MySqlConnector", false, false),
        ["MongoDB.Driver"] = new("MongoDB.Driver", true, false, Alone: "transaction"),
        ["RabbitMQ.Client.Publisher"] = new("RabbitMQ.Client", false, false),
        ["RabbitMQ.Client.Subscriber"] = new("RabbitMQ consumer", true, true),
        ["MassTransit"] = new("MassTransit", true, true, true),
        ["Quartz"] = new("Quartz job", true, true),
    };

    private static ActivityListener? listener;

    /// <param name="sources">What the app wants to have as steps besides the libraries that are known.</param>
    public static void Start(IEnumerable<string> sources)
    {
        if (listener != null)
        {
            return;
        }
        foreach (var source in sources.Where(source => !GraphQLEvents.Covers(source)))
        {
            Libraries.TryAdd(source, new Library(source, true, true));
        }
        listener = new ActivityListener
        {
            ShouldListenTo = source => Libraries.ContainsKey(source.Name),
            Sample = (ref ActivityCreationOptions<ActivityContext> options) =>
                Decide(options.Source, options.Kind, options.Parent),
            SampleUsingParentId = (ref ActivityCreationOptions<string> options) =>
                Decide(options.Source, options.Kind, default),
            ActivityStarted = activity => Safely.Run(() => Begin(activity)),
            ActivityStopped = activity => Safely.Run(() => End(activity)),
            ExceptionRecorder = (activity, exception, ref _) => activity.SetCustomProperty(Thrown, exception),
        };
        ActivitySource.AddActivityListener(listener);
    }

    private static bool IsWanted(ActivitySource source) =>
        Sdk.Running != null && (Place.IsInside || Libraries[source.Name].IsJob);

    /// <summary>
    /// What a library tells others about a trace depends on what this says. An OpenTelemetry of the app decides about it
    /// alone.
    /// </summary>
    private static ActivitySamplingResult Decide(ActivitySource source, ActivityKind kind, ActivityContext parent)
    {
        if (!IsWanted(source))
        {
            return ActivitySamplingResult.None;
        }
        var isToldToOthers = kind == ActivityKind.Producer || !Place.IsInside;
        var isSampled = Place.Step.Entry?.IsSampled ?? (parent == default || parent.TraceFlags.HasFlag(ActivityTraceFlags.Recorded));
        return isToldToOthers && isSampled && !OtherTelemetry.IsThere
            ? ActivitySamplingResult.AllDataAndRecorded
            : ActivitySamplingResult.AllData;
    }

    private static void Begin(Activity activity)
    {
        if (Sdk.Running is not { } sending)
        {
            return;
        }
        var library = Libraries[activity.Source.Name];
        var parent = activity.Parent;
        var step = StartStep(activity, library, sending);
        if (step != Step.None)
        {
            activity.SetCustomProperty(Key, new Running(step, Place.Current));
            if (library.IsAround && activity.OperationName != library.Alone)
            {
                Place.Current = step;
            }
        }
        // What a job sends has to go on with its trace
        if (!activity.Recorded && (OtherTelemetry.IsThere || !(library.IsChained || step.IsEntry)))
        {
            Activity.Current = parent;
        }
    }

    /// <summary>
    /// An OpenTelemetry of the app may not listen to this library, and then nobody but the sender said something.
    /// </summary>
    private static bool IsParentSampled(Activity activity) =>
        ActivityContext.TryParse(activity.ParentId, null, out var parent)
        && parent.TraceFlags.HasFlag(ActivityTraceFlags.Recorded);

    private static Step StartStep(Activity activity, Library library, Sending sending)
    {
        var place = Place.Step;
        if (place.Entry is { } entry)
        {
            // Some libraries tell about a call, and then about each part of it
            return place.NativeName == library.Native && place.Layer is Layer.Db or Layer.External
                ? Step.None
                : Step.Start(
                    Describe(activity, library),
                    place,
                    activity.TraceId == entry.TraceId ? activity.SpanId : null
                );
        }
        if (!library.IsJob || activity.Kind is ActivityKind.Client or ActivityKind.Producer)
        {
            return Step.None;
        }
        // Unlike the IDs of a message, an activity around it in this app is one that Vittas does not know
        var parentId = activity.Parent == null ? activity.ParentSpanId : default;
        return Step.StartEntry(
            new StepOptions(activity.DisplayName, Layer.Job, library.Native),
            new Entry(sending, activity.TraceId, activity.Recorded || IsParentSampled(activity), parentId != default),
            activity.SpanId,
            parentId
        );
    }

    /// <summary>Opening a connection is free most of the time, because it comes from a pool.</summary>
    private static bool IsConnecting(Activity activity) =>
        activity.Source.Name == "MySqlConnector" && activity.OperationName == "Open"
        || activity.Source.Name == "Npgsql" && activity.OperationName.StartsWith("CONNECT", StringComparison.Ordinal);

    private static StepOptions Describe(Activity activity, Library library)
    {
        var options = new StepOptions(activity.DisplayName, LayerOf(activity), library.Native);
        return IsConnecting(activity) ? options.Lazy() with { Name = "connect" } : options;
    }

    private static Layer LayerOf(Activity activity) =>
        IsOfDatabase(activity) ? Layer.Db
        : activity.Kind is ActivityKind.Client or ActivityKind.Producer ? Layer.External
        : Layer.Provider;

    private static bool IsOfDatabase(Activity activity) =>
        activity.Source.Name is "Npgsql" or "MySqlConnector" || TagOf(activity, "db.system.name", "db.system") != null;

    /// <summary>
    /// Quartz gives all of its jobs the same name, and has their own one in a tag. That is an ID when the app gave none.
    /// </summary>
    private static string NameOf(Activity activity)
    {
        var name = TagOf(activity, "quartz.job.name", "job.name") as string;
        if (!Guid.TryParse(name, out _))
        {
            return name ?? activity.DisplayName;
        }
        var type = (TagOf(activity, "quartz.job.type", "job.type") as string ?? activity.DisplayName).Split(',')[0];
        return type[(type.LastIndexOf('.') + 1)..];
    }

    private static object? TagOf(Activity activity, params string[] names) =>
        names.Select(activity.GetTagItem).FirstOrDefault(value => value != null);

    private static void End(Activity activity)
    {
        if (activity.GetCustomProperty(Key) is not Running running)
        {
            return;
        }
        var step = running.Step;
        if (ReferenceEquals(Place.Current, step))
        {
            Place.Current = running.Before;
        }
        Describe(step, activity);
        var failure = FailureOf(activity);
        if (!step.IsEntry)
        {
            step.End(failure);
            if (activity.Kind != ActivityKind.Consumer || step.Entry is not { Root.Layer: Layer.Job } entry)
            {
                return;
            }
            if (failure == null)
            {
                // It can have tried more than once
                entry.Forgive(activity.DisplayName);
            }
            else
            {
                // A library that handles messages keeps the exception, and tells the one that brought it that all is well
                entry.Fail(failure, activity.DisplayName);
            }
        }
        else
        {
            Job.Finish(step, failure);
        }
    }

    private static Failure? FailureOf(Activity activity)
    {
        if (activity.GetCustomProperty(Thrown) is Exception thrown)
        {
            return Failure.Of(thrown);
        }
        if (activity.Status != ActivityStatusCode.Error)
        {
            return null;
        }
        if (activity.Events.FirstOrDefault(happened => happened.Name == "exception") is { Name: not null } told && !IsOfDatabase(activity))
        {
            var texts = told.Tags.ToDictionary(tag => tag.Key, tag => tag.Value as string ?? "");
            return Failure.Told(
                texts.GetValueOrDefault(Names.ExceptionType, "Exception"),
                texts.GetValueOrDefault(Names.ExceptionMessage, ""),
                texts.GetValueOrDefault(Names.ExceptionStack, "")
            );
        }
        var type = TagOf(activity, "error.type", "db.response.status_code") as string;
        return Failure.Without(type ?? "Error", activity.StatusDescription ?? "", later => IsOf(activity, later));
    }

    private static bool IsOf(Activity activity, Exception thrown) =>
        thrown is System.Data.Common.DbException
        || activity.Source.Name == "MongoDB.Driver" && (thrown is TimeoutException || Causes.IsOfMongo(thrown));

    /// <summary>Only what is known to have no personal data in it, under the names that OpenTelemetry uses now.</summary>
    private static void Describe(Step step, Activity activity)
    {
        if (!IsConnecting(activity))
        {
            step.Rename(NameOf(activity));
        }
        if (!step.IsEntry)
        {
            step.Become(LayerOf(activity));
        }
        if (step.Layer == Layer.Db)
        {
            step.Describe(Names.DatabaseSystem, TagOf(activity, "db.system.name", "db.system"));
            step.Describe(Names.Database, TagOf(activity, "db.namespace", "db.name"));
            step.Describe(Names.Operation, TagOf(activity, "db.operation.name"));
            step.Describe(
                Names.Query,
                TagOf(activity, "db.query.text", "db.statement")
                    // Only its name is told when the app calls a procedure
                    ?? (TagOf(activity, "db.stored_procedure.name") is { } procedure ? $"CALL {procedure}" : null)
            );
            step.Describe(Names.Server, TagOf(activity, "server.address", "net.peer.name"));
            step.Describe(Names.Port, PortOf(activity));
        }
    }

    /// <summary>Npgsql leaves it out, but its description of the database has it unless it is the usual one.</summary>
    private static object? PortOf(Activity activity)
    {
        if (activity.Source.Name != "Npgsql" || activity.GetTagItem("server.address") == null)
        {
            return TagOf(activity, "server.port", "net.peer.port", "network.peer.port");
        }
        var source = activity.GetTagItem("db.npgsql.data_source") as string ?? "";
        return Port.Match(source) is { Success: true } found ? int.Parse(found.Groups[1].Value, CultureInfo.InvariantCulture) : 5432;
    }

    [GeneratedRegex("""(?:^|;)Port=(\d{1,5})(?:;|$)""")]
    private static partial Regex Port { get; }

    private sealed record Running(Step Step, IPlace? Before);
}
