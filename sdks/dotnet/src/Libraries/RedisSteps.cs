using System.Collections;
using System.Linq.Expressions;
using System.Net;
using System.Reflection;
using System.Runtime.CompilerServices;
using KhonLabs.VittasSdk.Core;
using KhonLabs.VittasSdk.Send;

namespace KhonLabs.VittasSdk.Libraries;

/// <summary>Measures the commands of a connection of StackExchange.Redis.</summary>
/// <remarks>
/// The library says nothing while it works. It notes the times of each command in a session that someone gives it, and the
/// steps are made of those notes when the step around them ends. It has one place for whoever gives the sessions, so the
/// app says which connection is measured, and one that is measured already is left alone.
/// </remarks>
internal static class RedisSteps
{
    /// <summary>A job that runs for days must not keep the notes of all its commands.</summary>
    private const int Many = 1_000;

    private static readonly ConditionalWeakTable<Step, Notes> Known = [];

    private sealed class Notes(object session)
    {
        private int commands;
        private int hasPromised;
        private int isWaiting;

        public object Session => session;

        /// <summary>Says yes only once.</summary>
        public bool IsNew() => Interlocked.Exchange(ref hasPromised, 1) == 0;

        /// <summary>Says yes when nobody is about to collect them.</summary>
        public bool Wait() => Interlocked.Exchange(ref isWaiting, 1) == 0;

        public void HasWaited() => Volatile.Write(ref isWaiting, 0);

        public bool IsFull() => Interlocked.Increment(ref commands) % Many == 0;
    }

    private sealed record Command(string Name, long StartedAt, long EndedAt, EndPoint? Server, int? Database);

    /// <summary>
    /// What the library has. It is one of the app, so its classes only have a name here, and the names keep them in an app
    /// that is trimmed.
    /// </summary>
    private static class Library
    {
        public static readonly Type? Connection = Type.GetType("StackExchange.Redis.IConnectionMultiplexer, StackExchange.Redis");
        public static readonly MethodInfo? Register = Type.GetType("StackExchange.Redis.IConnectionMultiplexer, StackExchange.Redis")
            ?.GetMethod("RegisterProfiler");
        public static readonly FieldInfo? Provider = Type.GetType("StackExchange.Redis.ConnectionMultiplexer, StackExchange.Redis")
            ?.GetField("_profilingSessionProvider", BindingFlags.Instance | BindingFlags.NonPublic);

        private const string Session = "StackExchange.Redis.Profiling.ProfilingSession, StackExchange.Redis";
        public static readonly ConstructorInfo? Make = Type.GetType(Session)?.GetConstructor([typeof(object)]);
        public static readonly MethodInfo? Finish = Type.GetType(Session)?.GetMethod("FinishProfiling");

        private const string Profiled = "StackExchange.Redis.Profiling.IProfiledCommand, StackExchange.Redis";
        public static readonly PropertyInfo? Created = Type.GetType(Profiled)?.GetProperty("CommandCreated");
        public static readonly PropertyInfo? Elapsed = Type.GetType(Profiled)?.GetProperty("ElapsedTime");
        public static readonly PropertyInfo? Name = Type.GetType(Profiled)?.GetProperty("Command");
        public static readonly PropertyInfo? Server = Type.GetType(Profiled)?.GetProperty("EndPoint");
        public static readonly PropertyInfo? Database = Type.GetType(Profiled)?.GetProperty("Db");
    }

    /// <summary>Says no when this is no connection to Redis, or someone measures it already.</summary>
    public static string? Measure(object connection)
    {
        if (Library.Connection?.IsInstanceOfType(connection) != true)
        {
            return $"{connection.GetType().Name} is no connection of StackExchange.Redis";
        }
        if (Library.Provider is { } place && place.DeclaringType!.IsInstanceOfType(connection) && place.GetValue(connection) != null)
        {
            return "something else measures the connection already, and there can be only one";
        }
        if (
            Library.Register is not { } register
            || Library.Make is not { } make
            || Library.Finish == null
            || Library.Created == null
            || Library.Elapsed == null
        )
        {
            return "this version of StackExchange.Redis tells about them in another way";
        }
        // The type of the function is only known now, so this puts one around `SessionOf`
        var asked = Expression.Call(
            typeof(RedisSteps).GetMethod(nameof(SessionOf), BindingFlags.Static | BindingFlags.NonPublic)!,
            Expression.Constant(() => make.Invoke([null]), typeof(Func<object>))
        );
        var give = register.GetParameters()[0].ParameterType;
        register.Invoke(connection, [Expression.Lambda(give, Expression.Convert(asked, make.DeclaringType!)).Compile()]);
        return null;
    }

    /// <summary>The library asks this before each command, on the thread that sends it.</summary>
    private static object? SessionOf(Func<object> make)
    {
        try
        {
            var step = Place.Step;
            if (step.Entry == null || Sdk.Running == null)
            {
                return null;
            }
            var notes = Known.GetValue(step, _ => new Notes(make()));
            if (notes.IsFull())
            {
                Collect(step, notes);
            }
            if (notes.IsNew())
            {
                step.BeforeEnd(() => Collect(step, notes));
            }
            if (step.HasEnded && notes.Wait())
            {
                CollectSoon(step, notes);
            }
            return notes.Session;
        }
        catch (Exception mistake)
        {
            Safely.Report(mistake);
            return null;
        }
    }

    /// <summary>For work that goes on after its step, which has no other moment to ask at.</summary>
    private static void CollectSoon(Step around, Notes notes) =>
        ThreadPool.UnsafeQueueUserWorkItem(
            async _ =>
            {
                await Task.Delay(TimeSpan.FromSeconds(1)).ConfigureAwait(false);
                notes.HasWaited();
                Safely.Run(() => Collect(around, notes));
            },
            null
        );

    private static void Collect(Step around, Notes notes)
    {
        var found = Library.Finish!.Invoke(notes.Session, null) as IEnumerable;
        var commands = (found ?? Array.Empty<object>()).Cast<object>().Select(Read).OrderBy(command => command.StartedAt).ToArray();
        for (var first = 0; first < commands.Length;)
        {
            // An app can send thousands before the answer to the first one arrives, and they are a single step
            var end = commands[first].EndedAt;
            var next = first + 1;
            while (next < commands.Length && commands[next].StartedAt < end)
            {
                end = Math.Max(end, commands[next].EndedAt);
                next++;
            }
            Step.Record(Describe(commands[first], next - first), around, commands[first].StartedAt, end);
            first = next;
        }
    }

    private static Command Read(object command)
    {
        var start = Clock.NanosecondsOf((DateTime)Library.Created!.GetValue(command)!);
        var took = (TimeSpan)Library.Elapsed!.GetValue(command)!;
        return new Command(
            Library.Name?.GetValue(command) as string ?? "command",
            start,
            start + (long)took.TotalNanoseconds,
            Library.Server?.GetValue(command) as EndPoint,
            Library.Database?.GetValue(command) as int?
        );
    }

    private static StepOptions Describe(Command command, int count)
    {
        var attributes = new List<KeyValuePair<string, object>> { new(Names.DatabaseSystem, "redis") };
        if (count == 1)
        {
            attributes.Add(new(Names.Operation, command.Name));
        }
        if (command.Database is >= 0 and var database)
        {
            attributes.Add(new(Names.Database, $"{database}"));
        }
        var (host, port) = command.Server switch
        {
            DnsEndPoint name => (name.Host, name.Port),
            IPEndPoint address => ($"{address.Address}", address.Port),
            _ => (null, 0),
        };
        if (host != null)
        {
            attributes.Add(new(Names.Server, host));
            attributes.Add(new(Names.Port, port));
        }
        return new StepOptions(count == 1 ? command.Name : $"PIPELINE {count}", Layer.Db, "StackExchange.Redis", attributes);
    }
}
