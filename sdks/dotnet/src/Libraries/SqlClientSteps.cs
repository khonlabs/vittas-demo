using System.Data.Common;
using System.Runtime.CompilerServices;
using KhonLabs.VittasSdk.Core;

namespace KhonLabs.VittasSdk.Libraries;

/// <summary>Measures the queries of <c>Microsoft.Data.SqlClient</c>.</summary>
internal static class SqlClientSteps
{
    private const string Prefix = "Microsoft.Data.SqlClient.Write";
    private static readonly ConditionalWeakTable<object, Step> Running = [];

    public static void Hear(string name, object? data)
    {
        if (!name.StartsWith(Prefix, StringComparison.Ordinal))
        {
            return;
        }
        switch (name[Prefix.Length..])
        {
            case "CommandBefore" when Peek.At<DbCommand>(data, "Command") is { } command:
                Running.AddOrUpdate(command, Step.Start(Commands.Describe(command, "SqlClient")));
                break;
            case "CommandAfter" or "CommandError" when Peek.At<DbCommand>(data, "Command") is { } command:
                End(command, name, data);
                break;
            case "ConnectionOpenBefore" when Peek.At<DbConnection>(data, "Connection") is { } connection:
                // Free most of the time, because it comes from a pool
                Running.AddOrUpdate(connection, Step.Start(Commands.Connect(connection, "SqlClient").Lazy()));
                break;
            case "ConnectionOpenAfter" or "ConnectionOpenError" when Peek.At<DbConnection>(data, "Connection") is { } connection:
                End(connection, name, data);
                break;
        }
    }

    private static void End(object key, string name, object? data)
    {
        if (Running.TryGetValue(key, out var step))
        {
            Running.Remove(key);
            step.End(name.EndsWith("Error", StringComparison.Ordinal) ? Commands.FailureOf(Peek.At<Exception>(data, "Exception")) : null);
        }
    }
}
