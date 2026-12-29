using System.Data.Common;
using System.Net.Http;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using KhonLabs.VittasSdk.Clean;

namespace KhonLabs.VittasSdk.Core;

/// <summary>Looks through an exception and everything that caused it.</summary>
internal static class Causes
{
    /// <summary>A cause that leads back to itself must not hang.</summary>
    private const int Enough = 32;

    /// <summary>From the exception that the app sees to the root cause.</summary>
    public static IEnumerable<Exception> Of(Exception thrown)
    {
        var count = 0;
        for (var cause = thrown; cause != null && count < Enough; cause = cause.InnerException)
        {
            yield return cause;
            count++;
        }
    }

    /// <summary>The exception that says the most. Those below it are how .NET noticed.</summary>
    public static Exception RootOf(Exception thrown)
    {
        var root = thrown;
        foreach (var cause in Of(thrown))
        {
            root = cause;
            if (SaysMoreThan(cause, cause.InnerException))
            {
                break;
            }
        }
        return root;
    }

    private static bool SaysMoreThan(Exception cause, Exception? inner) =>
        cause switch
        {
            // Such as `Failed to connect to db:5432`, where the one inside does not say where to
            DbException => inner is not DbException,
            HttpRequestException => inner is SocketException,
            // `HttpClient.Timeout` was reached, and what follows only says that the socket was closed
            OperationCanceledException => inner is TimeoutException,
            // Names the field
            JsonException => true,
            // Such as `Connection failed, host queue:5672`
            _ when inner is SocketException => cause.GetType().Namespace is { } library
                && (
                    library.StartsWith("StackExchange.Redis", StringComparison.Ordinal)
                    || library.StartsWith("RabbitMQ.Client", StringComparison.Ordinal)
                    || library.StartsWith("MongoDB.Driver", StringComparison.Ordinal)
                ),
            _ when InvalidInput.IsAbout(cause) => true,
            _ => false,
        };

    /// <summary>An exception that wraps another one tells about the same event.</summary>
    public static bool IsSame(Exception one, Exception other) =>
        Of(one).Any(cause => ReferenceEquals(cause, other)) || Of(other).Any(cause => ReferenceEquals(cause, one));

    /// <summary>The code that databases give an error, such as <c>23505</c>. Empty for other exceptions.</summary>
    public static string SqlStateOf(Exception thrown) =>
        Of(thrown).OfType<DbException>().Select(error => error.SqlState).FirstOrDefault(state => !string.IsNullOrEmpty(state))
        ?? "";

    /// <summary>Data that breaks a rule of the database, such as an email address that is already taken.</summary>
    public static bool IsConstraint(Exception thrown) =>
        // The SQL standard has 23 for it. SQL Server and SQLite have numbers of their own
        SqlStateOf(thrown).StartsWith("23", StringComparison.Ordinal)
        || Of(thrown).OfType<DbException>().Any(error => NumberOf(error) is 547 or 2601 or 2627 or 515);

    /// <summary>MySqlConnector tells the number of an error, and not its exception.</summary>
    public static bool IsConstraintOfMySql(string number) =>
        number is "1022" or "1048" or "1062" or "1169" or "1216" or "1217" or "1451" or "1452" or "1557" or "1586" or "3819";

    private static int NumberOf(DbException error)
    {
        var type = error.GetType();
        return type.Name switch
        {
            "SqlException" => type.GetProperty("Number")?.GetValue(error) is int number ? number : 0,
            // Its one code for all of them, given the number that SQL Server has for a check
            "SqliteException" => type.GetProperty("SqliteErrorCode")?.GetValue(error) is 19 ? 547 : 0,
            _ => 0,
        };
    }

    /// <summary>The work stopped because nobody waits for it any more.</summary>
    public static bool IsDisconnected(Exception thrown) =>
        Of(thrown)
            .Any(cause =>
                cause is OperationCanceledException
                || cause.GetType().FullName
                    is "Microsoft.AspNetCore.Connections.ConnectionResetException"
                        or "Microsoft.AspNetCore.Connections.ConnectionAbortedException"
            );

    /// <summary>The stack of the root cause, which goes on with what the exceptions around it add.</summary>
    public static string StackOf(Exception thrown)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var stack = new StringBuilder();
        foreach (var cause in Of(thrown).Reverse())
        {
            foreach (var line in (cause.StackTrace ?? "").Split('\n'))
            {
                var frame = line.Trim();
                if (IsCode(frame) && seen.Add(frame))
                {
                    stack.Append("\n   ").Append(frame);
                }
            }
        }
        return stack.ToString();
    }

    /// <summary>The same from the text of an exception, without the messages that are in it.</summary>
    public static string StackIn(string text, Problem problem) =>
        $"{problem.Type}: {problem.Message}"
        + string.Concat(
            text.Split('\n')
                .Select(line => line.Trim())
                .Where(line => line.StartsWith("at ", StringComparison.Ordinal) && IsCode(line))
                .Select(line => $"\n   {line}")
        );

    /// <summary>Whether code that is not part of .NET had a part in it.</summary>
    public static bool HasCodeOfApp(Exception thrown) =>
        StackOf(thrown)
            .Split('\n', StringSplitOptions.RemoveEmptyEntries)
            .Select(frame => frame.Trim())
            .Any(frame =>
                !frame.StartsWith("at System.", StringComparison.Ordinal)
                && !frame.StartsWith("at Microsoft.", StringComparison.Ordinal)
            );

    /// <summary>Between the frames, .NET says where an <c>await</c> went on.</summary>
    private static bool IsCode(string frame) =>
        frame.Length > 0
        && !frame.StartsWith("---", StringComparison.Ordinal)
        && !frame.Contains(" KhonLabs.VittasSdk.", StringComparison.Ordinal);
}
