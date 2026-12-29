namespace KhonLabs.VittasSdk.Send;

/// <summary>The kinds of data that OpenTelemetry sends apart.</summary>
internal enum Signal
{
    Traces,
    Logs,
    Metrics,
}

internal static class Signals
{
    /// <summary>As it is in the path of a receiver.</summary>
    public static string Id(this Signal signal) =>
        signal switch
        {
            Signal.Traces => "traces",
            Signal.Logs => "logs",
            _ => "metrics",
        };
}
