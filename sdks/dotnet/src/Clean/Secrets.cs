using System.Text;
using System.Text.RegularExpressions;

namespace KhonLabs.VittasSdk.Clean;

/// <summary>Hides what is named like a secret. It cannot know about a secret that has another name.</summary>
internal static partial class Secrets
{
    /// <summary>Stands in place of a value that nobody else may read.</summary>
    public const string Hidden = "[Redacted]";

    /// <summary>What the names of secrets have in them, such as DB_PASSWORD or x-api-key.</summary>
    [GeneratedRegex(
        "pass(?:word|wd|phrase)|pwd|secret|token|authorization|cookie|credential|(?:api|private|access|account)[-_]?key",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant
    )]
    private static partial Regex Word { get; }

    /// <summary>
    /// Any name, and what is between it and its value: <c>"id":</c>, <c>\"id\":</c>, <c>'id' =></c> and <c>[id] =></c>. In
    /// YAML, a name with nothing behind it has other names in the lines below.
    /// </summary>
    [GeneratedRegex("""(?<![\w-])((?>[\w-]+))(?>\\*)(?>["']?)(?>\]?)(?>\s*)(=>|[:=])(?:(?>\s*)(?=[\[{"'\\])|(?>[^\S\n]*))""")]
    private static partial Regex NameInText { get; }

    /// <summary><c>x</c> and <c>Bearer x</c>.</summary>
    [GeneratedRegex(
        """\G(?>(?:(?:Bearer|Basic)\s+)?)(?>[^\s,;&)}\]]*)""",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant
    )]
    private static partial Regex PlainValue { get; }

    /// <summary>
    /// Who asks, as in <c>postgres://user:password@db</c> and <c>https://token@github.com</c>. The password can have an @
    /// or a / as well, and a number in front of a / is a port.
    /// </summary>
    [GeneratedRegex("""://(?:(?<user>(?>(?:[^\s:/@"'<>]*:)?))[^\s/"'<>]*|(?<user>(?>[^\s:/@"'<>]*:))(?>\d*)[^\s/"'<>][^\s"'<>]{0,200})@""")]
    private static partial Regex UserInUrl { get; }

    /// <summary>
    /// A signed or an encrypted token says who someone is, whatever it is called. The first part is always JSON.
    /// </summary>
    [GeneratedRegex(@"(?<![\w-])eyJ(?>[\w-]{12,})\.(?>[\w-]*)\.(?>[\w-]*)(?>(?:\.[\w-]+){0,2})")]
    private static partial Regex WebToken { get; }

    /// <summary>The way that .NET prints what is in a dictionary or in the headers of a request.</summary>
    [GeneratedRegex(@"(?<=\[)(?<name>[\w:.-]{1,100}), (?<value>[^\]]*)")]
    private static partial Regex Pair { get; }

    /// <summary>
    /// The value in a connection string such as <c>Host=db;Password=a b, c;Database=shop</c>, which ends only at the next
    /// semicolon, and in a record that .NET prints, such as <c>Login { Password = a b, Name = ada }</c>.
    /// </summary>
    [GeneratedRegex(@"\G(?:(?<==\s?)(?:[^;\n"":]|:(?! )){0,300}?(?=;\s?\w[\w ]{0,40}=)|(?<= = )[^\n]{0,300}?(?=, \w{1,100} = | \}))")]
    private static partial Regex ValueWithSpaces { get; }

    /// <summary>The last value of a connection string.</summary>
    [GeneratedRegex(@"(?<=;\s?[\w ]{1,40}=\s?)\G(?>(?:[^;\n"":]|:(?! ))*)(?=[;\n""]|\z)")]
    private static partial Regex LastValue { get; }

    /// <summary>Cleans text that people wrote for themselves, such as a line of a log.</summary>
    /// <param name="limit">How long the text can get.</param>
    public static string Hide(string text, int limit) =>
        // Reading all of a very long text would hold up the app. Twice the limit, so that no secret is cut in half.
        Cut(HideIn(Cut(text, 2 * limit)), limit);

    public static string Cut(string text, int length)
    {
        if (text.Length <= length)
        {
            return text;
        }
        // Half of an emoji is no text
        return text[..(char.IsHighSurrogate(text[length - 1]) ? length - 1 : length)];
    }

    /// <summary>Whether a value with this name must not be sent.</summary>
    public static bool IsSecret(string name) => Word.IsMatch(name);

    private static string HideIn(string given)
    {
        var text = given.Contains("://", StringComparison.Ordinal)
            ? UserInUrl.Replace(given, $"://${{user}}{Hidden}@")
            : given;
        text = HideNamed(text);
        return text.Contains("eyJ", StringComparison.Ordinal) ? WebToken.Replace(text, Hidden) : text;
    }

    private static string HideNamed(string text)
    {
        if (!IsSecret(text))
        {
            return text;
        }
        if (text.Contains('['))
        {
            text = Pair.Replace(text, pair => IsSecret(pair.Groups["name"].Value) ? $"{pair.Groups["name"].Value}, {Hidden}" : pair.Value);
        }
        var hidden = new StringBuilder();
        var at = 0;
        while (NameInText.Match(text, at) is { Success: true } name)
        {
            var end = name.Index + name.Length;
            hidden.Append(text, at, end - at);
            at = end;
            var called = name.Groups[1].Value;
            var word = Word.Match(called);
            if (word.Success)
            {
                var value = ValueAt(at, text, IsHeader(word.Value, name.Groups[2].Value));
                // `max_tokens: 512` counts something
                var isCount =
                    called.AsSpan(word.Index).Equals("tokens", StringComparison.OrdinalIgnoreCase)
                    && value.All(char.IsAsciiDigit);
                hidden.Append(value.Length == 0 || isCount ? value : Hidden);
                at += value.Length;
            }
        }
        return hidden.Append(text, at, text.Length - at).ToString();
    }

    private static bool IsHeader(string word, string sign) =>
        sign == ":"
        && (
            word.Equals("authorization", StringComparison.OrdinalIgnoreCase)
            || word.Equals("cookie", StringComparison.OrdinalIgnoreCase)
        );

    /// <summary>A value without an end was cut, so it goes on to the end of the text.</summary>
    private static string ValueAt(int start, string text, bool isHeader)
    {
        var quote = start;
        while (quote < text.Length && text[quote] == '\\')
        {
            quote++;
        }
        if (quote < text.Length && text[quote] is '"' or '\'')
        {
            return text[start..EndOfQuoted(quote, text, quote - start)];
        }
        if (start < text.Length && text[start] is '[' or '{')
        {
            return text[start..EndOfBrackets(start, text)];
        }
        if (isHeader)
        {
            // These have spaces in them, as in `Cookie: theme=dark; sid=1`
            var end = text.IndexOf('\n', start);
            return end < 0 ? text[start..] : text[start..end];
        }
        return ValueWithSpaces.Match(text, start) is { Success: true } value ? value.Value
            : LastValue.Match(text, start) is { Success: true } last ? last.Value
            : PlainValue.Match(text, start).Value;
    }

    /// <summary>
    /// JSON inside of other text has backslashes in front of its quotes, as in <c>\"x\"</c>. A quote with more of them is a
    /// part of the value.
    /// </summary>
    private static int EndOfQuoted(int start, string text, int escapes)
    {
        var backslashes = 0;
        for (var at = start + 1; at < text.Length; at++)
        {
            if (text[at] == '\\')
            {
                backslashes++;
                continue;
            }
            if (text[at] == text[start] && (backslashes == escapes || escapes == 0 && backslashes % 2 == 0))
            {
                return at + 1;
            }
            backslashes = 0;
        }
        return text.Length;
    }

    private static int EndOfBrackets(int start, string text)
    {
        var depth = 0;
        var backslashes = 0;
        for (var at = start; at < text.Length; at++)
        {
            switch (text[at])
            {
                case '\\':
                    backslashes++;
                    continue;
                case '"'
                or '\'':
                    at = EndOfQuoted(at, text, backslashes) - 1;
                    break;
                case '['
                or '{':
                    depth++;
                    break;
                case ']'
                or '}':
                    depth--;
                    if (depth == 0)
                    {
                        return at + 1;
                    }
                    break;
            }
            backslashes = 0;
        }
        return text.Length;
    }
}
