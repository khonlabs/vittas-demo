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

        public object Session => session;

        /// <summary>Says yes only once.</summary>
        public bool IsNew() => Interlocked.Exchange(ref hasPromised, 1) == 0;

        public bool IsFull() => Interlocked.Increment(ref commands) % Many == 0;
    }

    private sealed record Command(string Name, long StartedAt, long EndedAt, EndPoint? Server, int? Database);

    /// <summary>Says no when this is no connection to Redis, or someone measures it already.</summary>
    public static string? Measure(object connection)
    {
        var type = connection.GetType();
        var register = type.GetMethod("RegisterProfiler");
        var give = register?.GetParameters().FirstOrDefault()?.ParameterType;
        if (give is not { IsGenericType: true } || give.GetGenericTypeDefinition() != typeof(Func<>))
        {
            return $"{type.Name} is no connection of StackExchange.Redis";
        }
        var known = type.GetField("_profilingSessionProvider", BindingFlags.Instance | BindingFlags.NonPublic)?.GetValue(connection);
        if (known != null)
        {
            return "something else measures the connection already, and there can be only one";
        }
        var session = give.GetGenericArguments()[0];
        var make = session.GetConstructor([typeof(object)])!;
        // The type of the function is only known now, so this puts one around `SessionOf`
        var asked = Expression.Call(
            typeof(RedisSteps).GetMethod(nameof(SessionOf), BindingFlags.Static | BindingFlags.NonPublic)!,
            Expression.Constant(() => make.Invoke([null]), typeof(Func<object>))
        );
        register!.Invoke(connection, [Expression.Lambda(give, Expression.Convert(asked, session)).Compile()]);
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
            return notes.Session;
        }
        catch (Exception mistake)
        {
            Safely.Report(mistake);
            return null;
        }
    }

    private static void Collect(Step around, Notes notes)
    {
        var found = notes.Session.GetType().GetMethod("FinishProfiling")!.Invoke(notes.Session, null) as IEnumerable;
        var commands = (found ?? Array.Empty<object>()).Cast<object>().Select(Read).OrderBy(command => command.StartedAt).ToArray();
        for (var first = 0; first < commands.Length; )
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
        var type = command.GetType();
        var start = Clock.NanosecondsOf((DateTime)type.GetProperty("CommandCreated")!.GetValue(command)!);
        var took = (TimeSpan)type.GetProperty("ElapsedTime")!.GetValue(command)!;
        return new Command(
            type.GetProperty("Command")?.GetValue(command) as string ?? "command",
            start,
            start + (long)took.TotalNanoseconds,
            type.GetProperty("EndPoint")?.GetValue(command) as EndPoint,
            type.GetProperty("Db")?.GetValue(command) as int?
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
