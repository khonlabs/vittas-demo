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
                if (Running.TryGetValue(command, out var step))
                {
                    Running.Remove(command);
                    step.End(Peek.At<Exception>(data, "Exception"));
                }
                break;
            case "ConnectionOpenError":
                // Nobody has begun a query yet, so this is the only step that can say what is wrong
                Step.Start(new StepOptions("connect", Layer.Db, "SqlClient", [new(Names.DatabaseSystem, "microsoft.sql_server")]))
                    .End(Peek.At<Exception>(data, "Exception"));
                break;
        }
    }
}
