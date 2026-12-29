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
        output.Message(5, () => Otlp.Value(output, Secrets.Hide(Text, Message.MaxLength)));
        foreach (var (key, value) in Values)
        {
            Otlp.Attribute(output, 6, key, Clean(key, value));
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

    /// <summary>Numbers and booleans are never secrets.</summary>
    private static object Clean(string name, object value) =>
        value is not string text ? value
        : Secrets.IsSecret(name) ? Secrets.Hidden
        : Secrets.Hide(text, MaxValueLength);
}
