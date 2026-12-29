namespace KhonLabs.VittasSdk.Core;

/// <summary>The common layers of every framework, in the order a request passes them.</summary>
internal enum Layer
{
    Request,
    Job,
    Middleware,
    Guard,
    Pipe,
    Handler,
    Provider,
    Db,
    External,
}

/// <summary>What OpenTelemetry calls a step, with its numbers.</summary>
internal enum SpanKind
{
    Internal = 1,
    Server = 2,
    Client = 3,
    Producer = 4,
    Consumer = 5,
}

internal static class Layers
{
    public static string Id(this Layer layer) =>
        layer switch
        {
            Layer.Request => "request",
            Layer.Job => "job",
            Layer.Middleware => "middleware",
            Layer.Guard => "guard",
            Layer.Pipe => "pipe",
            Layer.Handler => "handler",
            Layer.Provider => "provider",
            Layer.Db => "db",
            _ => "external",
        };

    /// <param name="isEntry">Every span of a server counts as a request of its own.</param>
    public static SpanKind Kind(this Layer layer, bool isEntry) =>
        layer switch
        {
            Layer.Db or Layer.External => SpanKind.Client,
            Layer.Job when isEntry => SpanKind.Consumer,
            Layer.Request when isEntry => SpanKind.Server,
            _ => SpanKind.Internal,
        };
}
