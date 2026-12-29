using System.Data.Common;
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

    public static void Hear(string name, object? data)
    {
        if (
            !name.StartsWith(Prefix, StringComparison.Ordinal)
            || Peek.At<DbCommand>(data, "Command") is not { } command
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
            case "CommandExecuted" or "CommandError" or "CommandCanceled":
                if (Running.TryGetValue(command, out var step))
                {
                    Running.Remove(command);
                    step.End(Peek.At<Exception>(data, "Exception"));
                }
                break;
        }
    }
}
