using System.Text.RegularExpressions;

namespace KhonLabs.VittasSdk.Clean;

/// <summary>The text of an exception, which repeats values that must not leave the app.</summary>
internal static partial class Message
{
    /// <summary>
    /// How long a line of a log and the text of an exception can be. Longer ones are a payload that someone printed whole.
    /// </summary>
    public const int MaxLength = 8_192;

    /// <summary>
    /// Text that takes longer to read was made to hold up the app, so nothing of it is sent. Callers can write into the
    /// message of an exception, so no pattern below may go back over the same text again and again: each one that begins
    /// to fit goes on to the end when it finds no better one.
    /// </summary>
    private static readonly TimeSpan Patience = TimeSpan.FromMilliseconds(100);

    /// <summary>
    /// Where a database starts to show the row or its statement, or a library what it sent, as in
    /// <c>Detail: Key (email)=(ada@example.com) already exists.</c>
    /// </summary>
    private static readonly Regex Row = Make(
        """(?:\n[ \t]*\[?(?:detail|where|params|parameters):|; SQL statement:\n|[:.] In scope |: while executing '?function ).*""",
        RegexOptions.IgnoreCase
    );

    /// <summary>
    /// Such as the person who a mail server does not know. No error needs it to be understood. What has a version behind
    /// the @ is a package.
    /// </summary>
    private static readonly Regex Email = Make("""(?<![\w.+-])(?>[\w.+-]+)@(?!v?\d+\.\d)(?>[\w-]+)(?>(?:\.[\w-]+)+)""", RegexOptions.None);

    private static readonly Regex Url = Make("""\bhttps?://(?>[^\s"'<>]+)""", RegexOptions.None);

    /// <summary>
    /// How a database or .NET says that it does not accept a value. The value goes to the last quote, because it can have
    /// quotes itself, and to the end of the text when that was cut.
    /// </summary>
    /// <param name="Signs">
    /// What the text has in it when the pattern can fit. Looking for them takes far less time, and nearly every text has
    /// none.
    /// </param>
    internal sealed record Refusal(Regex Pattern, string Shape, string[] Signs)
    {
        public string HideIn(string text) =>
            Signs.Any(sign => text.Contains(sign, StringComparison.Ordinal)) ? Pattern.Replace(text, Shape) : text;
    }

    private static Refusal Of(string pattern, string shape, params string[] signs) =>
        new(Make(pattern, RegexOptions.None), shape, signs);

    private static Regex Make(string pattern, RegexOptions options) =>
        new(pattern, options | RegexOptions.Singleline | RegexOptions.CultureInvariant, Patience);

    internal static readonly Refusal[] Refusals =
    [
        // PostgreSQL
        Of("""(Batch entry \d+ )(?:.*?( was aborted)|.*)""", "$1?$2", "Batch entry "),
        Of("""(invalid input (?:syntax|value) for (?>[^:"]*): )"(?:.*"|.*)""", "$1\"?\"", "invalid input "),
        Of(
            """(malformed \w+ literal: |in tsquery: |out of range: )"(?:.*"|.*)""",
            "$1\"?\"",
            "malformed ",
            "in tsquery: ",
            "out of range: "
        ),
        Of(""" "(?>[^"]*)"( is out of range for type)""", " \"?\"$1", " is out of range for type"),
        Of("""(\bKey \([^\n]{1,500}?\)=)\((?:.*\)|.*)""", "$1(?)", ")=("),
        // MySQL and MariaDB
        Of("""(Duplicate entry )'(?:.*'( for key)|.*)""", "$1'?'$2", "Duplicate entry "),
        Of("""([Ii]ncorrect \w+ value: )'(?:.*'( for )|.*'|.*)""", "$1'?'$2", "ncorrect "),
        Of("""(syntax to use near )'(?:.*'( at line )|.*)""", "$1'?'$2", "syntax to use near "),
        // SQL Server
        Of("""(duplicate key value is )\((?:.*\)|.*)""", "$1(?)", "duplicate key value is "),
        Of("""(converting the \w+ value )'(?:.*'( to data type)|.*)""", "$1'?'$2", "converting the "),
        Of("""(Truncated value: )'(?:.*'|.*)""", "$1'?'", "Truncated value: "),
        Of("""(quotation mark after the character string )'(?:.*'|.*)""", "$1'?'", "quotation mark after the character string "),
        // MongoDB
        Of("""(dup key: )\{(?:.*\}|.*)""", "$1{?}", "dup key: "),
        // Its client goes on with the state of every server, which is different each time
        Of("""(A timeout occurred after \S+ selecting a server) .*""", "$1", "A timeout occurred after "),
        // StackExchange.Redis goes on with the next command, whose key can be about a person, and with counts of everything
        Of("""((?:Timeout (?:performing|awaiting)|The message timed out in the backlog) .{1,200}?ms\)).*""", "$1", "ms)"),
        Of("""( to service this operation)\b.*""", "$1", " to service this operation"),
        Of("""^(\w+) \([^)]*\) on ([^\s/]+)/.*""", "$1 on $2", "-read, "),
        // H2
        Of(
            """((?:error converting|for column "[^\n]{1,200}?":|Cannot parse "[^"\n]{1,60}" constant) )"(?:.*"|.*)""",
            "$1\"?\"",
            "error converting ",
            "for column ",
            "Cannot parse "
        ),
        Of("""(key violation: "[^\n]{1,500}?\( /\* )(?:.*\)"|.*)""", "$1?)\"", "key violation: "),
        // ClickHouse
        Of(
            """((?:Cannot (?:parse|convert) string|Unknown element) )'(?:.*' |.*)""",
            "$1'?' ",
            "Cannot parse string ",
            "Cannot convert string ",
            "Unknown element "
        ),
        Of("""(\(parsed just )'(?:.*'\)|.*)""", "$1'?')", "(parsed just "),
        Of("""(\bValue )[^\n]{1,1000}?( cannot be parsed as )""", "$1?$2", " cannot be parsed as "),
        Of(
            """(Cannot (?:parse uuid|parse date here:|read floating point value here:) )(?:.*(: Cannot parse )|.*)""",
            "$1?$2",
            "Cannot parse uuid ",
            "Cannot parse date here: ",
            "Cannot read floating point value here: "
        ),
        // .NET itself, when it reads a number, a date, an enum or a key of a dictionary
        Of("""((?:input string|[Ss]tring|Requested value|given key|DateTime represented by the string) )'(?:.*'( was | is )|.*)""", "$1'?'$2", " was "),
        Of("""(same key has already been added\. Key: ).*""", "$1?", "Key: "),
        Of(""" \('(?:.*'\)( must )|.*)""", " ('?')$1", "') must "),
        Of("""( must (?:not )?be (?:equal|greater|less)[a-z ]{0,40} )'(?:.*'|.*)""", "$1'?'", " must "),
        Of("""(Actual value was ).*""", "$1?.", "Actual value was "),
        Of("""^.*( is not a valid value for )""", "?$1", " is not a valid value for "),
        Of("""((?<![\w-])[Kk]ey(?: in dictionary)?: )'(?:.*'|.*)""", "$1'?'", "ey: '", "dictionary: '"),
        // ASP.NET Core, when it binds the arguments of a handler
        Of("""(Failed to bind parameter "[^"]*" from ")(?:.*"|.*)""", "$1?\"", "Failed to bind parameter "),
        Of("""((?:The )?value )'(?!\?')(?:.*'( is (?:not valid|invalid))|.*)""", "$1'?'$2", "value '"),
        // System.Text.Json quotes the letter that it stopped at, and names the keys of a dictionary in its path
        Of("""'[^\n]{1,8}?'( is (?:an )?invalid )""", "'?'$1", "invalid "),
        Of("""(Path: )\$(?:.*?( \| LineNumber: )|.*)""", "$1$$$2", "Path: $"),
        // Newtonsoft
        Of(
            """((?:Could not convert \w+ to [\w.]+|parsing value|Error converting value): )(?:.*?(\.? Path )|.*)""",
            "$1?$2",
            "Could not convert ",
            "parsing value: ",
            "Error converting value: "
        ),
        Of("""( Path )'(?:.*'(, line )|.*)""", "$1'?'$2", " Path '"),
        // EF Core, when the app has turned on `EnableSensitiveDataLogging`
        Of("""(key value(?:s|\(s\))? )'\{(?:.*\}'|.*)""", "$1'{?}'", "key value"),
    ];

    /// <summary>Hides values that a library repeats, the ids and queries of addresses, secrets and emails.</summary>
    public static string Clean(string message, int length = MaxLength)
    {
        try
        {
            var text = Row.Replace(Secrets.Cut(message, 2 * length), "", 1).Trim();
            foreach (var refusal in Refusals)
            {
                text = refusal.HideIn(text);
            }
            text = Url.Replace(text, found => CleanAddress(found.Value));
            // Secrets come first, because the end of `user:password@db.example.com` looks like an email
            text = Secrets.Hide(text, 2 * length);
            return Secrets.Cut(text.Contains('@') ? Email.Replace(text, "?") : text, length);
        }
        catch (RegexMatchTimeoutException)
        {
            return Secrets.Hidden;
        }
    }

    private static string CleanAddress(string found)
    {
        var address = found.TrimEnd('.', ',', ':', ';', ')');
        return Uri.TryCreate(address, UriKind.Absolute, out var uri)
            ? Address.Of(uri).Url + found[address.Length..]
            : Secrets.Hidden;
    }
}
