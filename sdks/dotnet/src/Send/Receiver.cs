using System.Diagnostics.Metrics;
using System.Globalization;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Authentication;

namespace KhonLabs.VittasSdk.Send;

/// <summary>What the receiver said to a batch.</summary>
/// <param name="Status">0 when there was no answer.</param>
/// <param name="Rest">How long it asks not to be called again.</param>
/// <param name="Reason">Why there was no answer, if that is known.</param>
internal sealed record Reply(int Status, TimeSpan Rest, string? Reason = null);

/// <summary>Sends batches over HTTP.</summary>
internal sealed class Receiver(Settings settings)
{
    private static readonly TimeSpan ShortestTimeout = TimeSpan.FromSeconds(5);

    /// <summary>
    /// A large batch over a slow line would never arrive if every try had the same short time, and all later ones would
    /// wait behind it.
    /// </summary>
    private static readonly TimeSpan LongestTimeout = TimeSpan.FromSeconds(30);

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
            ConnectTimeout = ShortestTimeout,
            // An address behind a name can change while the app runs
            PooledConnectionLifetime = TimeSpan.FromMinutes(5),
        }
    )
    {
        Timeout = Timeout.InfiniteTimeSpan,
    };

    /// <param name="failures">How often it was tried already.</param>
    public Reply Send(Signal signal, ReadOnlyMemory<byte> batch, int failures)
    {
        using var end = new CancellationTokenSource(TimeoutAfter(failures));
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, settings.EndpointOf(signal));
            request.Headers.Add(Settings.ApiKeyHeader, settings.ApiKey);
            request.Content = new ReadOnlyMemoryContent(batch);
            request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/x-protobuf");
            request.Content.Headers.ContentEncoding.Add("gzip");
            using var response = client.Send(request, HttpCompletionOption.ResponseHeadersRead, end.Token);
            return new Reply((int)response.StatusCode, RestOf(response));
        }
        catch (Exception mistake)
        {
            // Whatever it was, the next try can work
            return new Reply(0, TimeSpan.Zero, ReasonOf(mistake));
        }
    }

    private static TimeSpan TimeoutAfter(int failures)
    {
        var timeout = ShortestTimeout * Math.Pow(2, Math.Min(failures, 10));
        return timeout < LongestTimeout ? timeout : LongestTimeout;
    }

    private static string? ReasonOf(Exception mistake) =>
        mistake switch
        {
            { InnerException: AuthenticationException } => "This app does not trust its certificate.",
            OperationCanceledException when ThreadPool.PendingWorkItemCount > 0 =>
                "It took too long. The thread pool of your app is used up, which can be the reason.",
            _ => null,
        };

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
