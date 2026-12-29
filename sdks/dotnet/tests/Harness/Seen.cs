using Google.Protobuf;
using OpenTelemetry.Proto.Common.V1;
using OpenTelemetry.Proto.Trace.V1;

namespace Tests.Harness;

/// <summary>All that Vittas got about one request or job.</summary>
public sealed record Seen(IReadOnlyList<Span> Spans)
{
    public Span Root => Spans.Single(span => Spans.All(other => other.SpanId != span.ParentSpanId));

    public Span this[string name] => Spans.Single(span => span.Name == name);

    public IEnumerable<string> Names => Spans.OrderBy(span => span.StartTimeUnixNano).ThenBy(span => span.EndTimeUnixNano).Select(span => span.Name);

    /// <summary>The steps that are code of the app. Those of the framework are only there when they took a moment.</summary>
    public IEnumerable<string> OfApp =>
        Spans.Where(span => span.Get("fw.module") != null).OrderBy(span => span.StartTimeUnixNano).Select(span => span.Name);

    /// <summary>However many steps an exception passes through, it happened once.</summary>
    public (Span Step, Span.Types.Event Event) OnlyException =>
        Spans.SelectMany(span => span.Events.Select(happened => (span, happened))).Single();

    public bool Has(string name) => Spans.Any(span => span.Name == name);

    /// <summary>Such as <c>GET /orders > OrdersController.List > SELECT orders</c>.</summary>
    public string PathTo(string name)
    {
        var path = new List<string>();
        for (var span = this[name]; span != null; span = Spans.FirstOrDefault(other => other.SpanId == span.ParentSpanId))
        {
            path.Insert(0, span.Name);
        }
        return string.Join(" > ", path);
    }
}

public static class Spans
{
    public static object? Get(this Span span, string name) => ValueOf(span.Attributes, name);

    public static object? ValueOf(IEnumerable<KeyValue> attributes, string name)
    {
        var value = attributes.SingleOrDefault(attribute => attribute.Key == name)?.Value;
        return value?.ValueCase switch
        {
            null or AnyValue.ValueOneofCase.None => null,
            AnyValue.ValueOneofCase.StringValue => value.StringValue,
            AnyValue.ValueOneofCase.IntValue => value.IntValue,
            AnyValue.ValueOneofCase.BoolValue => value.BoolValue,
            AnyValue.ValueOneofCase.DoubleValue => value.DoubleValue,
            _ => value,
        };
    }

    public static string? Layer(this Span span) => span.Get("fw.layer") as string;

    public static bool Failed(this Span span) => span.Status.Code == Status.Types.StatusCode.Error;

    public static string Hex(this ByteString id) => Convert.ToHexStringLower(id.Span);
}
