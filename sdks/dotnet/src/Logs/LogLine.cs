using System.Diagnostics;
using KhonLabs.VittasSdk.Clean;
using KhonLabs.VittasSdk.Core;
using KhonLabs.VittasSdk.Send;
using Microsoft.Extensions.Logging;

namespace KhonLabs.VittasSdk.Logs;

/// <summary>One line that the app wrote to its log.</summary>
/// <param name="Scope">Who wrote it, such as <c>Shop.OrderService</c>.</param>
/// <param name="Values">What the app logged next to the message. All are texts, numbers or booleans.</param>
/// <param name="Thrown">The exception that the line is about.</param>
internal sealed record LogLine(
    string Scope,
    long At,
    LogLevel Level,
    string Text,
    IReadOnlyList<KeyValuePair<string, object>> Values,
    ExceptionEvent? Thrown,
    ActivityTraceId TraceId,
    ActivitySpanId SpanId
) : IItem
{
    /// <summary>Longer text is a payload that slipped in, not a description of the problem.</summary>
    public const int MaxValueLength = 16_384;

    /// <summary>For everything together that the app logged next to one message, as in every SDK.</summary>
    private const int MaxValuesLength = 16_384;

    /// <summary>What a value counts besides its name and text, because there can be thousands of numbers as well.</summary>
    private const int ValueLength = 8;

    public int Weight { get; } =
        200 + Text.Length + (Thrown?.Stack.Length ?? 0) + Values.Sum(pair => pair.Value is string text ? text.Length : 8);

    public void Write(Protobuf output)
    {
        var (number, name) = Level switch
        {
            LogLevel.Trace => (1, "trace"),
            LogLevel.Debug => (5, "debug"),
            LogLevel.Information => (9, "info"),
            LogLevel.Warning => (13, "warn"),
            LogLevel.Error => (17, "error"),
            _ => (21, "fatal"),
        };
        output.Fixed(1, At);
        output.Number(2, number);
        output.Text(3, name);
        output.Message(5, () => Otlp.Value(output, Clean(TextWithoutSecrets(), Message.MaxLength)));
        var left = MaxValuesLength;
        foreach (var (key, value) in Values)
        {
            left -= key.Length + ValueLength;
            if (left <= 0)
            {
                break;
            }
            var cleaned = Clean(key, value, left);
            left -= (cleaned as string)?.Length ?? 0;
            Otlp.Attribute(output, 6, key, cleaned);
        }
        if (Thrown != null)
        {
            PackedStep.Write(output, 6, Thrown);
        }
        if (TraceId != default)
        {
            Otlp.Ids(output, 9, 10, TraceId, SpanId);
        }
        output.Fixed(11, At);
    }

    /// <summary>
    /// The text has every value in it once more, as in <c>login of {User} with {Password}</c>, where only the name of the
    /// value says that it is a secret.
    /// </summary>
    private string TextWithoutSecrets()
    {
        var text = Text;
        foreach (var (name, value) in Values)
        {
            // A shorter one would take letters out of other words
            if (value is string { Length: > 2 } secret && Secrets.IsSecret(name))
            {
                text = text.Replace(secret, Secrets.Hidden, StringComparison.Ordinal);
            }
        }
        return text;
    }

    /// <summary>Numbers and booleans are never secrets.</summary>
    private object Clean(string name, object value, int length) =>
        value is not string text ? value
        : Secrets.IsSecret(name) ? Secrets.Hidden
        : Clean(text, length);

    /// <summary>
    /// A line about an error has the message of the error in it, with the values that a database writes there. Many only
    /// have that, as in <c>logger.LogError(error.Message)</c>.
    /// </summary>
    private string Clean(string text, int length) =>
        Thrown != null || Level >= LogLevel.Error ? Message.Clean(text, length) : Secrets.Hide(text, length);
}
