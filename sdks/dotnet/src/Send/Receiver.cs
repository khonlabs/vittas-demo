using System.Diagnostics.Metrics;
using System.Globalization;
using System.Net.Http;
using System.Net.Http.Headers;

namespace KhonLabs.VittasSdk.Send;

/// <summary>What the receiver said to a batch.</summary>
/// <param name="Status">0 when there was no answer.</param>
/// <param name="Rest">How long it asks not to be called again.</param>
internal sealed record Reply(int Status, TimeSpan Rest);

/// <summary>Sends batches over HTTP.</summary>
internal sealed class Receiver(Settings settings)
{
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(5);

    /// <summary>A proxy that limits requests can ask for a longer rest, but not for one without end.</summary>
    private static readonly TimeSpan LongestAskedRest = TimeSpan.FromSeconds(60);

    private readonly HttpClient client = new(
        new SocketsHttpHandler
        {
            // Without these, the app would see our requests in its own traces and metrics
            ActivityHeadersPropagator = null,
            MeterFactory = new OwnMeters(),
            // Following one would turn the request into a GET, and hide that the address is wrong
            AllowAutoRedirect = false,
            UseCookies = false,
            ConnectTimeout = Timeout,
            // An address behind a name can change while the app runs
            PooledConnectionLifetime = TimeSpan.FromMinutes(5),
        }
    )
    {
        Timeout = Timeout,
    };

    public Reply Send(Signal signal, ReadOnlyMemory<byte> batch)
    {
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, settings.EndpointOf(signal));
            request.Headers.Add(Settings.ApiKeyHeader, settings.ApiKey);
            request.Content = new ReadOnlyMemoryContent(batch);
            request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/x-protobuf");
            request.Content.Headers.ContentEncoding.Add("gzip");
            using var response = client.Send(request, HttpCompletionOption.ResponseHeadersRead);
            return new Reply((int)response.StatusCode, RestOf(response));
        }
        catch (Exception)
        {
            // Whatever it was, the next try can work
            return new Reply(0, TimeSpan.Zero);
        }
    }

    private static TimeSpan RestOf(HttpResponseMessage response)
    {
        var asked = response.Headers.RetryAfter?.Delta ?? TimeSpan.Zero;
        return asked < LongestAskedRest ? asked : LongestAskedRest;
    }

    /// <summary>The meters of .NET belong to the whole process unless someone gives others.</summary>
    private sealed class OwnMeters : IMeterFactory
    {
        public Meter Create(MeterOptions options) =>
            new(new MeterOptions("KhonLabs.Vittas.Sending") { Scope = this });

        public void Dispose() { }
    }
}
