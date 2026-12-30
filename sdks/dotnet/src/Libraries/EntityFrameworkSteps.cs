using System.Data.Common;
using System.Reflection;
using System.Runtime.CompilerServices;
using KhonLabs.VittasSdk.Core;

namespace KhonLabs.VittasSdk.Libraries;

/// <summary>
/// Measures the queries that EF Core sends to databases whose own library tells nothing, such as SQLite.
/// </summary>
internal static class EntityFrameworkSteps
{
    private const string Prefix = "Microsoft.EntityFrameworkCore.Database.Command.";
    private static readonly ConditionalWeakTable<object, Step> Running = [];

    /// <summary>The names of its classes keep these in a trimmed app. EF Core is loaded when it tells something.</summary>
    private static class Told
    {
        public static readonly PropertyInfo? Command = Type.GetType(
            "Microsoft.EntityFrameworkCore.Diagnostics.CommandEventData, Microsoft.EntityFrameworkCore.Relational"
        )
            ?.GetProperty("Command");

        public static readonly PropertyInfo? Method = Type.GetType(
            "Microsoft.EntityFrameworkCore.Diagnostics.CommandEventData, Microsoft.EntityFrameworkCore.Relational"
        )
            ?.GetProperty("ExecuteMethod");

        public static readonly PropertyInfo? CommandOfReader = Type.GetType(
            "Microsoft.EntityFrameworkCore.Diagnostics.DataReaderEventData, Microsoft.EntityFrameworkCore.Relational"
        )
            ?.GetProperty("Command");

        public static readonly PropertyInfo? Exception = Type.GetType(
            "Microsoft.EntityFrameworkCore.Diagnostics.CommandErrorEventData, Microsoft.EntityFrameworkCore.Relational"
        )
            ?.GetProperty("Exception");
    }

    public static void Hear(string name, object? data)
    {
        if (name == $"{Prefix}DataReaderDisposing")
        {
            if (Told.CommandOfReader?.GetValue(data) is { } read)
            {
                End(read, null);
            }
            return;
        }
        if (
            !name.StartsWith(Prefix, StringComparison.Ordinal)
            // The others have no command, or have it in another class
            || name[Prefix.Length..] is not ("CommandExecuting" or "CommandExecuted" or "CommandError" or "CommandCanceled")
            || Told.Command?.GetValue(data) is not DbCommand command
            || Commands.IsMeasured(command)
        )
        {
            return;
        }
        switch (name[Prefix.Length..])
        {
            case "CommandExecuting":
                Running.AddOrUpdate(command, Step.Start(Commands.Describe(command, "EF Core")));
                break;
            // The database still works while the app reads the rows, and tells when that is over
            case "CommandExecuted" when Told.CommandOfReader != null && $"{Told.Method?.GetValue(data)}" == "ExecuteReader":
                break;
            case "CommandError":
                End(command, Commands.FailureOf(Told.Exception?.GetValue(data)));
                break;
            default:
                End(command, null);
                break;
        }
    }

    private static void End(object command, Failure? failure)
    {
        if (Running.TryGetValue(command, out var step))
        {
            Running.Remove(command);
            step.End(failure);
        }
    }
}
