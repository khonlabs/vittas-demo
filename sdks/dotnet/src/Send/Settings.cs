using System.Text.RegularExpressions;

namespace KhonLabs.VittasSdk.Send;

/// <summary>
/// What an app says about itself and where its data goes. Every value can come from its options or from a standard
/// variable of OpenTelemetry.
/// </summary>
/// <param name="variable">Gives the value of a variable, or nothing.</param>
internal sealed partial class Settings(VittasOptions options, Func<string, string?> variable)
{
    /// <summary>The header that carries the key of the project.</summary>
    public const string ApiKeyHeader = "x-vittas-key";
    private const string DefaultEndpoint = "http://localhost:4318";

    /// <summary>The end of an address that someone copied with the path of one kind of data.</summary>
    [GeneratedRegex("/(?:v1/(?:traces|logs|metrics)/?)?$")]
    private static partial Regex SignalPath { get; }

    private readonly Dictionary<Signal, Uri> endpoints = [];

    private string First(string? own, params string[] names) =>
        !string.IsNullOrWhiteSpace(own)
            ? own.Trim()
            : names.Select(variable).FirstOrDefault(value => !string.IsNullOrWhiteSpace(value))?.Trim() ?? "";

    private static bool Is(string value, string word) => value.Equals(word, StringComparison.OrdinalIgnoreCase);

    public bool IsDisabled => Is(First(null, "OTEL_SDK_DISABLED"), "true");
    public bool SendsLogs => options.Logs ?? !Is(First(null, "OTEL_LOGS_EXPORTER"), "none");
    public bool SendsMetrics => options.Metrics ?? !Is(First(null, "OTEL_METRICS_EXPORTER"), "none");
    public string Service => First(options.Service, "OTEL_SERVICE_NAME");
    public string Version => First(options.Version);
    public string Environment => First(options.Environment);

    /// <summary>Empty when the app has none.</summary>
    public string ApiKey { get; } = KeyOf(options, variable);

    private static string KeyOf(VittasOptions options, Func<string, string?> variable)
    {
        if (!string.IsNullOrWhiteSpace(options.ApiKey))
        {
            return options.ApiKey.Trim();
        }
        var headers = variable("OTEL_EXPORTER_OTLP_HEADERS") ?? variable("OTEL_EXPORTER_OTLP_TRACES_HEADERS") ?? "";
        return PairsOf(headers).GetValueOrDefault(ApiKeyHeader, "");
    }

    /// <summary>What the app says about itself in the variables of OpenTelemetry.</summary>
    public Dictionary<string, string> DeclaredAttributes => PairsOf(First(null, "OTEL_RESOURCE_ATTRIBUTES"));

    /// <summary>The value of a variable that is not about Vittas.</summary>
    public string Variable(string name) => First(null, name);

    /// <summary>
    /// The full address for one kind of data, from a base address or one that already has a path.
    /// </summary>
    /// <exception cref="FormatException">It is no address.</exception>
    public Uri EndpointOf(Signal signal)
    {
        lock (endpoints)
        {
            if (!endpoints.TryGetValue(signal, out var known))
            {
                known = FindEndpoint(signal);
                endpoints[signal] = known;
            }
            return known;
        }
    }

    private Uri FindEndpoint(Signal signal)
    {
        var own = First(null, $"OTEL_EXPORTER_OTLP_{signal.Id().ToUpperInvariant()}_ENDPOINT");
        if (string.IsNullOrWhiteSpace(options.Endpoint) && own.Length > 0)
        {
            return Checked(own);
        }
        var given = First(options.Endpoint, "OTEL_EXPORTER_OTLP_ENDPOINT", "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT");
        var root = given.Length == 0 ? DefaultEndpoint : given;
        return Checked($"{SignalPath.Replace(root, "", 1)}/v1/{signal.Id()}");
    }

    private static Uri Checked(string address) =>
        Uri.TryCreate(address, UriKind.Absolute, out var uri) && uri.Scheme is "http" or "https"
            ? uri
            : throw new FormatException($"\"{address}\" is not an address, such as {DefaultEndpoint}");

    /// <summary>Reads the format of OpenTelemetry, as in <c>service.version=1.2.0,team=shop</c>.</summary>
    private static Dictionary<string, string> PairsOf(string text)
    {
        var pairs = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var pair in text.Split(','))
        {
            var middle = pair.IndexOf('=');
            if (middle > 0)
            {
                pairs[pair[..middle].Trim()] = Uri.UnescapeDataString(pair[(middle + 1)..].Trim());
            }
        }
        return pairs;
    }
}
