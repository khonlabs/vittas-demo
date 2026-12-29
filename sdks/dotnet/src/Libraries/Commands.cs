using System.Data.Common;
using KhonLabs.VittasSdk.Core;

namespace KhonLabs.VittasSdk.Libraries;

/// <summary>Describes the query that a library of .NET is about to send.</summary>
internal static class Commands
{
    /// <summary>These tell about their queries themselves, also when the app uses them without EF Core.</summary>
    public static bool IsMeasured(DbCommand command) =>
        command.GetType().Namespace is "Npgsql" or "MySqlConnector" or "Microsoft.Data.SqlClient";

    public static StepOptions Describe(DbCommand command, string library)
    {
        var system = SystemOf(command);
        var attributes = new List<KeyValuePair<string, object>> { new(Names.DatabaseSystem, system) };
        if (command.Connection is { } connection)
        {
            // For a database in a file, this is the path of the file
            if (connection.Database.Length > 0)
            {
                attributes.Add(new(Names.Database, connection.Database));
            }
            if (system != "sqlite" && connection.DataSource.Length > 0)
            {
                attributes.AddRange(ServerIn(connection.DataSource));
            }
        }
        attributes.Add(new(Names.Query, command.CommandText));
        return new StepOptions("query", Layer.Db, library, attributes);
    }

    private static string SystemOf(DbCommand command)
    {
        var name = command.GetType().Namespace ?? "";
        return name switch
        {
            _ when name.Contains("SqlClient", StringComparison.Ordinal) => "microsoft.sql_server",
            _ when name.Contains("Sqlite", StringComparison.OrdinalIgnoreCase) => "sqlite",
            _ when name.Contains("Oracle", StringComparison.Ordinal) => "oracle.db",
            _ when name.Contains("MySql", StringComparison.Ordinal) => "mysql",
            _ when name.Contains("Firebird", StringComparison.Ordinal) => "firebirdsql",
            _ => "other_sql",
        };
    }

    /// <summary>Such as <c>tcp:db,1433</c> of SQL Server.</summary>
    private static IEnumerable<KeyValuePair<string, object>> ServerIn(string source)
    {
        var parts = source[(source.IndexOf(':') + 1)..].Split(',');
        yield return new(Names.Server, parts[0].Trim());
        if (parts.Length > 1 && int.TryParse(parts[1], out var port))
        {
            yield return new(Names.Port, port);
        }
    }
}
