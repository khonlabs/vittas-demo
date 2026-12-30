using System.Collections;
using System.Diagnostics;
using System.Globalization;
using KhonLabs.VittasSdk.Core;

namespace KhonLabs.VittasSdk.Send;

/// <summary>
/// Packs data the way every receiver of OpenTelemetry reads it. The numbers are those of the fields in its
/// <see href="https://github.com/open-telemetry/opentelemetry-proto">schema</see>.
/// </summary>
/// <remarks>
/// The exporter of OpenTelemetry does the same, but it is one more thing that an app has to have in the right version, and
/// it does not keep what has not arrived.
/// </remarks>
internal static class Otlp
{
    /// <summary>Lists inside of lists can go on without end when one has itself in it.</summary>
    private const int MaxDepth = 8;

    /// <summary>
    /// Packs one kind of data, which all have the same frame around them. An item that cannot be written is left out.
    /// </summary>
    public static void Pack(
        Protobuf output,
        IReadOnlyList<KeyValuePair<string, object>> app,
        IEnumerable<IItem> items
    )
    {
        output.Clear();
        output.Message(
            1,
            () =>
            {
                output.Message(1, () => Attributes(output, 1, app));
                foreach (var made in items.GroupBy(item => item.Scope))
                {
                    output.Message(2, () => WriteScope(output, made));
                }
            }
        );
    }

    private static void WriteScope(Protobuf output, IGrouping<string, IItem> made)
    {
        output.Message(
            1,
            () =>
            {
                output.Text(1, made.Key);
                if (made.Key == Names.Scope)
                {
                    output.Text(2, Sdk.Version);
                }
            }
        );
        foreach (var item in made)
        {
            var before = output.Size;
            try
            {
                output.Message(2, () => item.Write(output));
            }
            catch (Exception mistake)
            {
                output.CutTo(before);
                Safely.Report(mistake);
            }
        }
    }

    public static void Attributes(
        Protobuf output,
        int field,
        IEnumerable<KeyValuePair<string, object>> attributes
    )
    {
        foreach (var (name, value) in attributes)
        {
            Attribute(output, field, name, value);
        }
    }

    public static void Attribute(Protobuf output, int field, string name, object? value) =>
        Attribute(output, field, name, value, 0);

    private static void Attribute(Protobuf output, int field, string name, object? value, int depth) =>
        output.Message(
            field,
            () =>
            {
                output.Text(1, name);
                output.Message(2, () => Value(output, value, depth));
            }
        );

    public static void Value(Protobuf output, object? value) => Value(output, value, 0);

    private static void Value(Protobuf output, object? value, int depth)
    {
        switch (value)
        {
            case string text:
                output.Text(1, text);
                break;
            case bool yes:
                output.Number(2, yes ? 1 : 0);
                break;
            case sbyte or byte or short or ushort or int or uint or long:
                output.Number(3, Convert.ToInt64(value, CultureInfo.InvariantCulture));
                break;
            case float or double:
                output.Real(4, Convert.ToDouble(value, CultureInfo.InvariantCulture));
                break;
            case IDictionary pairs when depth < MaxDepth:
                output.Message(
                    6,
                    () =>
                    {
                        foreach (DictionaryEntry pair in pairs)
                        {
                            Attribute(output, 1, TextOf(pair.Key), pair.Value, depth + 1);
                        }
                    }
                );
                break;
            case Array all when depth < MaxDepth:
                output.Message(
                    5,
                    () =>
                    {
                        foreach (var one in all)
                        {
                            output.Message(1, () => Value(output, one, depth + 1));
                        }
                    }
                );
                break;
            case null:
                break;
            default:
                output.Text(1, TextOf(value));
                break;
        }
    }

    public static string TextOf(object? value) => Convert.ToString(value, CultureInfo.InvariantCulture) ?? "";

    /// <summary>The IDs of a step, whose fields have other numbers wherever they are.</summary>
    public static void Ids(Protobuf output, int trace, int span, ActivityTraceId traceId, ActivitySpanId spanId)
    {
        Span<byte> bytes = stackalloc byte[16];
        traceId.CopyTo(bytes);
        output.Bytes(trace, bytes);
        Id(output, span, spanId);
    }

    public static void Id(Protobuf output, int field, ActivitySpanId id)
    {
        Span<byte> bytes = stackalloc byte[8];
        id.CopyTo(bytes);
        output.Bytes(field, bytes);
    }
}
