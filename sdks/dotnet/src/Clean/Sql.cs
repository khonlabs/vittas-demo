using System.Text;
using System.Text.RegularExpressions;

namespace KhonLabs.VittasSdk.Clean;

/// <summary>
/// Takes the values out of a query. Reads it once from left to right, so quotes inside text are not misread.
/// </summary>
internal sealed partial class Sql
{
    /// <summary>
    /// Longer text is an insert of many rows, or has a file in it. The rest would only cost time, and is not kept anyway.
    /// </summary>
    public const int MaxLength = 16_384;

    [GeneratedRegex(
        """\G(?:0[xob](?>[\da-f_]+)|(?>\d[\d_]*)(?:\.(?>[\d_]+))?(?:e[+-]?(?>\d+))?)""",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant
    )]
    private static partial Regex Number { get; }

    [GeneratedRegex("""\G\$(?>\w*)\$""")]
    private static partial Regex DollarTag { get; }

    /// <summary>As in <c>q'[it's]'</c>, where the app chooses the sign after the quote.</summary>
    [GeneratedRegex("""\Gn?q'.""", RegexOptions.IgnoreCase | RegexOptions.Singleline | RegexOptions.CultureInvariant)]
    private static partial Regex OracleQuote { get; }

    /// <summary>Names of columns and positions of parameters, such as <c>total2</c> and <c>$1</c>.</summary>
    [GeneratedRegex("""\G(?:(?>[\w\u0080-\uFFFF]+)|[$?:@](?>\w+))""")]
    private static partial Regex Name { get; }

    /// <summary>EF Core puts settings of the connection in front of what it saves.</summary>
    [GeneratedRegex("""^(?>(?:\W*SET\s[^;]*;)*)(?>\W*)((?>\w+))""", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Operation { get; }

    /// <summary>A procedure has no table.</summary>
    [GeneratedRegex("""^\W*CALL\s+((?>[\w."`\[\]]+))""", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Procedure { get; }

    /// <summary><c>EXTRACT(HOUR FROM created_at)</c> uses the word FROM with a column name.</summary>
    [GeneratedRegex(
        """\b(?:extract|substring|trim|overlay)(?>\s*)\((?>[^()]*)\)""",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant
    )]
    private static partial Regex FromInFunction { get; }

    [GeneratedRegex(
        """\b(?:from|into|update|join|table)(?>\s+)(?:only(?>\s+)|if(?>\s+)(?:not(?>\s+))?exists(?>\s+))?((?>[\w."`\[\]]+))""",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant
    )]
    private static partial Regex Table { get; }

    private readonly string text;
    private readonly bool isMySql;
    private readonly bool isOracle;
    private readonly bool isSqlServer;

    /// <summary>A comment can have others inside it, and ends where the outer one does.</summary>
    private readonly bool nestsComments;

    /// <summary>A backslash in front of a quote makes it a part of the text.</summary>
    private readonly bool escapes;
    private readonly StringBuilder shape = new();
    private int at;

    private Sql(string text, string system)
    {
        this.text = text;
        isMySql = system is "mysql" or "mariadb";
        isOracle = system == "oracle.db";
        isSqlServer = system == "microsoft.sql_server";
        nestsComments = isSqlServer || system is "postgresql" or "h2database";
        escapes = isMySql || system == "clickhouse";
    }

    /// <summary>
    /// Replaces every value in a query with <c>?</c>, leaving only its shape. Comments are removed because apps often put
    /// data in them.
    /// </summary>
    public static string Clean(string query, string system) => new Sql(Secrets.Cut(query, MaxLength), system).Read();

    /// <summary>The short name of a query, such as <c>SELECT orders</c>.</summary>
    public static string SummaryOf(string query)
    {
        var summary = Operation.Match(query).Groups[1].Value.ToUpperInvariant();
        var call = Procedure.Match(query);
        var table = call.Success ? call : Table.Match(FromInFunction.Replace(query, ""));
        if (!table.Success)
        {
            return summary;
        }
        var path = table.Groups[1].Value.Replace("\"", "").Replace("`", "").Replace("[", "").Replace("]", "");
        return $"{summary} {path[(path.LastIndexOf('.') + 1)..]}";
    }

    private string Read()
    {
        while (at < text.Length)
        {
            var start = at;
            if (SkipSpace() || SkipComment())
            {
                WriteSpace();
            }
            else if (SkipValue())
            {
                shape.Append('?');
            }
            else
            {
                if (!SkipName())
                {
                    at++;
                }
                shape.Append(text, start, at - start);
            }
        }
        return shape.ToString().TrimEnd();
    }

    private void WriteSpace()
    {
        if (shape.Length > 0 && shape[^1] != ' ')
        {
            shape.Append(' ');
        }
    }

    private bool SkipSpace()
    {
        var start = at;
        while (at < text.Length && char.IsWhiteSpace(text[at]))
        {
            at++;
        }
        return at > start;
    }

    private bool StartsWith(string sign) => string.CompareOrdinal(text, at, sign, 0, sign.Length) == 0;

    private bool SkipComment()
    {
        if (StartsWith("--") || isMySql && text[at] == '#')
        {
            SkipPast("\n", at);
        }
        else if (StartsWith("/*"))
        {
            SkipBlock();
        }
        else
        {
            return false;
        }
        return true;
    }

    private void SkipBlock()
    {
        var depth = 0;
        do
        {
            var opens = StartsWith("/*") && (depth == 0 || nestsComments);
            var closes = !opens && StartsWith("*/");
            depth +=
                opens ? 1
                : closes ? -1
                : 0;
            at += opens || closes ? 2 : 1;
        } while (depth > 0 && at < text.Length);
        at = Math.Min(at, text.Length);
    }

    /// <summary>Goes to the end when there is no such text, because the query was cut or mistyped.</summary>
    private void SkipPast(string end, int from)
    {
        var index = from >= text.Length ? -1 : text.IndexOf(end, from, StringComparison.Ordinal);
        at = index < 0 ? text.Length : index + end.Length;
    }

    private bool SkipValue()
    {
        var first = text[at];
        if (first == '\'')
        {
            SkipQuoted('\'', escapes);
        }
        else if (first == '"' && isMySql)
        {
            SkipQuoted('"', true);
        }
        else if (first is 'E' or 'e' && !isMySql && at + 1 < text.Length && text[at + 1] == '\'')
        {
            at++;
            SkipQuoted('\'', true);
        }
        // Text in the letters of a country, and bytes
        else if (first is 'N' or 'n' or 'X' or 'x' or 'B' or 'b' && at + 1 < text.Length && text[at + 1] == '\'')
        {
            at++;
            SkipQuoted('\'', escapes);
        }
        else if (isOracle && Skip(OracleQuote))
        {
            SkipPast($"{EndOfOracleQuote(text[at - 1])}'", at);
        }
        else if (char.IsAsciiDigit(first))
        {
            Skip(Number);
        }
        else if (first == '$' && isSqlServer && at + 1 < text.Length && char.IsAsciiDigit(text[at + 1]))
        {
            // Money
            at++;
            Skip(Number);
        }
        else if (first == '$' && !isMySql)
        {
            var start = at;
            if (!Skip(DollarTag))
            {
                return false;
            }
            SkipPast(text[start..at], at);
        }
        else
        {
            return false;
        }
        return true;
    }

    private static char EndOfOracleQuote(char start) =>
        start switch
        {
            '[' => ']',
            '{' => '}',
            '(' => ')',
            '<' => '>',
            _ => start,
        };

    private bool Skip(Regex pattern)
    {
        var found = pattern.Match(text, at);
        at += found.Length;
        return found.Success;
    }

    /// <summary>
    /// A quote inside the text is written twice, which reads the same as two texts next to each other.
    /// </summary>
    private void SkipQuoted(char quote, bool escapes)
    {
        for (at++; at < text.Length; at++)
        {
            if (text[at] == '\\' && escapes)
            {
                at++;
            }
            else if (text[at] == quote)
            {
                at++;
                if (at >= text.Length || text[at] != quote)
                {
                    return;
                }
            }
        }
        at = text.Length;
    }

    private bool SkipName()
    {
        var first = text[at];
        if (first is '"' or '`')
        {
            SkipPast($"{first}", at + 1);
            return true;
        }
        if (first == '[' && isSqlServer)
        {
            SkipPast("]", at + 1);
            return true;
        }
        return Skip(Name);
    }
}
