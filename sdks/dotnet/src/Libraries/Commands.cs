using System.Data;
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
        var attributes = command.Connection is { } connection
            ? Describe(connection)
            : [new(Names.DatabaseSystem, SystemOf(command.GetType()))];
        // The text of a procedure is only its name, which would read like an operation
        var isCall = command.CommandType == CommandType.StoredProcedure;
        attributes.Add(new(Names.Query, isCall ? $"CALL {command.CommandText}" : command.CommandText));
        return new StepOptions("query", Layer.Db, library, attributes);
    }

    public static StepOptions Connect(DbConnection connection, string library) =>
        new("connect", Layer.Db, library, Describe(connection));

    private static List<KeyValuePair<string, object>> Describe(DbConnection connection)
    {
        var system = SystemOf(connection.GetType());
        var attributes = new List<KeyValuePair<string, object>> { new(Names.DatabaseSystem, system) };
        if (connection.Database.Length > 0)
        {
            attributes.Add(new(Names.Database, connection.Database));
        }
        // For a database in a file, this is the path of the file
        if (system != "sqlite" && connection.DataSource.Length > 0)
        {
            attributes.AddRange(ServerIn(connection.DataSource));
        }
        return attributes;
    }

    /// <summary>A query that failed is never shown as one that went well, also when nobody can say why it did.</summary>
    public static Failure FailureOf(object? thrown) =>
        thrown is Exception known ? Failure.Of(known) : Failure.Without("Error", "", later => later is DbException);

    private static string SystemOf(Type library)
    {
        var name = library.Namespace ?? "";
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
