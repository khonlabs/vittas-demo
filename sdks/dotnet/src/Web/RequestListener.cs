using System.Diagnostics;
using System.Net.Sockets;
using System.Net.WebSockets;
using KhonLabs.VittasSdk.Clean;
using KhonLabs.VittasSdk.Core;
using KhonLabs.VittasSdk.Send;
using Microsoft.AspNetCore.Connections.Features;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.SignalR;

namespace KhonLabs.VittasSdk.Web;

/// <summary>
/// Hears from ASP.NET Core when a request starts and ends. This is the first and the last thing that the server does with
/// it, so nothing that the app does is missed.
/// </summary>
internal sealed class RequestListener : IObserver<KeyValuePair<string, object?>>
{
    private const string Request = "Microsoft.AspNetCore.Hosting.HttpRequestIn";
    private const string Start = $"{Request}.Start";
    private const string Stop = $"{Request}.Stop";
    private const string Matched = "Microsoft.AspNetCore.Routing.EndpointMatched";
    private const string Mvc = "Microsoft.AspNetCore.Mvc.";

    public static void ListenTo(DiagnosticListener server) => server.Subscribe(new RequestListener(), IsWanted);

    /// <summary>The server asks for the first name before it makes the activity of a request.</summary>
    private static bool IsWanted(string name) =>
        name is Request or Start or Stop or Matched || name.StartsWith(Mvc, StringComparison.Ordinal);

    public void OnCompleted() { }

    public void OnError(Exception error) { }

    public void OnNext(KeyValuePair<string, object?> heard)
    {
        try
        {
            switch (heard.Key)
            {
                case Start:
                    Begin((HttpContext)heard.Value!);
                    break;
                case Stop:
                    End((HttpContext)heard.Value!);
                    break;
                case Matched:
                    Match((HttpContext)heard.Value!);
                    break;
                default:
                    ActionSteps.Hear(heard.Value);
                    break;
            }
        }
        catch (Exception mistake)
        {
            Safely.Report(mistake);
        }
    }

    private static void Begin(HttpContext context)
    {
        if (Sdk.Running is not { } sending)
        {
            return;
        }
        var request = context.Request;
        var attributes = new List<KeyValuePair<string, object>>
        {
            new(Names.Method, request.Method),
            new(Names.Path, Address.ShapeOf(request.PathBase + request.Path)),
            new(Names.Scheme, request.Scheme),
        };
        if (request.Host.HasValue)
        {
            attributes.Add(new(Names.Server, request.Host.Host));
            if (request.Host.Port is { } port)
            {
                attributes.Add(new(Names.Port, port));
            }
        }
        // A body without a length comes in pieces, and nobody knows its size before the app has read it
        var body = context.Features.Get<IHttpRequestBodyDetectionFeature>();
        if ((request.ContentLength ?? (body is { CanHaveBody: false } ? 0 : null)) is { } size)
        {
            attributes.Add(new(Names.RequestSize, size));
        }
        var trace = RequestTrace.Start(
            sending,
            new StepOptions(request.Method, Layer.Request, "HTTP request", attributes),
            Activity.Current
        );
        var exchange = new Exchange(trace) { Caller = context.RequestAborted };
        context.Features.Set(exchange);
        CountedBody.Count(context, exchange);
        context.Response.OnStarting(OnStarting, (context, exchange));
        // The server calls this from the method that goes on with the request, so all of it belongs here now
        Place.Current = trace;
    }

    /// <summary>
    /// The headers leave the app right after this, because the server calls first what was registered last.
    /// </summary>
    private static Task OnStarting(object state)
    {
        var (context, exchange) = ((HttpContext, Exchange))state;
        Safely.Run(() =>
        {
            exchange.HeadersLeave();
            var status = context.Response.StatusCode;
            // A WebSocket over HTTP/2 is a CONNECT, and has no status of its own
            if (
                status == StatusCodes.Status101SwitchingProtocols
                || HttpMethods.IsConnect(context.Request.Method) && status < 300
            )
            {
                exchange.Accept();
            }
            else if (OnlyWaits(context.Response, exchange))
            {
                End(context, exchange);
            }
        });
        return Task.CompletedTask;
    }

    /// <summary>
    /// A caller without a better connection asks a hub for the next message, and waits for it. Nothing in the answer says so,
    /// and it would be a slow request. One that the hub refuses is an answer like any other.
    /// </summary>
    private static bool OnlyWaits(HttpResponse response, Exchange exchange) =>
        exchange is { WaitsSince: not null, IsAccepted: false, Escaped: null }
        && response.StatusCode < 400
        && !OpenEnded.Is(response.ContentType);

    private static void Match(HttpContext context)
    {
        if (Exchange.Of(context) is not { HasRoute: false } exchange)
        {
            return;
        }
        // The page for an error or a missing page is found the same way, and says nothing about the request
        var features = context.Features;
        if (
            features.Get<IExceptionHandlerFeature>() == null
            && features.Get<IStatusCodeReExecuteFeature>() == null
            && context.GetEndpoint() is { } endpoint
        )
        {
            exchange.HasRoute = true;
            exchange.Route = Routes.Of(context, endpoint);
        }
    }

    /// <summary>
    /// A hub of SignalR has one request that stays open, or many that wait for messages. Each message is a job of its own.
    /// </summary>
    public static bool IsHub(Endpoint endpoint) =>
        endpoint.Metadata.GetMetadata<HubMetadata>() != null
        && endpoint.Metadata.GetMetadata<Microsoft.AspNetCore.Http.Connections.NegotiateMetadata>() == null;

    /// <summary>The app is done with the request, and the server has yet to send the rest of the answer.</summary>
    public static void PipelineIsOver(HttpContext context, Exchange exchange, Exception? thrown)
    {
        var size = context.Response.ContentLength;
        var hasAll = context.Response.HasStarted && size != null && exchange.Written >= size;
        // A connection has no other end than that someone leaves it
        exchange.HasLeft = !exchange.IsAccepted && exchange.Caller.IsCancellationRequested && !hasAll;
        if (exchange.IsAccepted && thrown != null && IsLeft(context, exchange, thrown))
        {
            return;
        }
        if (thrown != null)
        {
            exchange.Escaped = thrown;
            if (exchange.IsOver)
            {
                // It only waited, so its request was sent long ago
                if (!Causes.IsDisconnected(thrown))
                {
                    Uncaught.Record($"{context.Request.Method} {exchange.Route}", thrown);
                }
                return;
            }
            exchange.Trace.Fail(Failure.Of(thrown));
        }
        else if (context.Features.Get<IExceptionHandlerFeature>() is { Error: { } handled })
        {
            // The app has made a page of it, and says with its status whether that was a failure
            if (context.Response.StatusCode >= 500)
            {
                exchange.Trace.Fail(Failure.Of(handled));
            }
        }
    }

    private static void End(HttpContext context)
    {
        Place.Current = null;
        if (Exchange.Of(context) is { } exchange)
        {
            End(context, exchange);
        }
    }

    private static void End(HttpContext context, Exchange exchange)
    {
        if (!exchange.End())
        {
            return;
        }
        var method = context.Request.Method;
        if (OnlyWaits(context.Response, exchange))
        {
            exchange.Trace.Root.Stop(exchange.WaitsSince);
            exchange.Trace.End(new RequestTrace.Answer(method, exchange.Route, null, null, false));
            return;
        }
        var status = StatusOf(context.Response, exchange);
        if ((GrpcStatus.FailureIn(context, Activity.Current, exchange.HasLeft) ?? ForwarderError.In(context)) is { } failure)
        {
            exchange.Trace.Fail(failure);
        }
        exchange.Trace.End(
            new RequestTrace.Answer(
                method,
                exchange.Route,
                status,
                // An answer to HEAD tells how long the body would be, and leaves it out
                exchange.IsAccepted ? null
                    : HttpMethods.IsHead(method) ? 0
                    : exchange.Written,
                exchange.HasLeft,
                new RequestTrace.Beginning(
                    exchange.IsAccepted ? StatusCodes.Status101SwitchingProtocols : status,
                    context.Response.ContentType,
                    exchange.HeadersAt,
                    exchange.FirstPartAt
                )
            )
        );
    }

    /// <summary>
    /// Whether the app threw because the caller left the connection. Many apps do not expect one that goes without closing its
    /// WebSocket, and throw the same when that happens to a WebSocket that they have opened themselves.
    /// </summary>
    private static bool IsLeft(HttpContext context, Exchange exchange, Exception thrown) =>
        Causes.IsDisconnected(thrown)
        || thrown is WebSocketException { WebSocketErrorCode: WebSocketError.ConnectionClosedPrematurely }
            && (exchange.Caller.IsCancellationRequested || HasHungUp(context));

    /// <summary>
    /// The app can find out a moment before the server tells everyone else, so this looks at the connection itself.
    /// </summary>
    private static bool HasHungUp(HttpContext context)
    {
        if (context.Features.Get<IConnectionSocketFeature>()?.Socket is not { } socket)
        {
            return false;
        }
        try
        {
            return socket.Poll(0, SelectMode.SelectRead) && socket.Available == 0;
        }
        catch (Exception closed) when (closed is ObjectDisposedException or SocketException)
        {
            return true;
        }
    }

    /// <summary>
    /// The server answers for an app that did not, and may only do so after this. Some servers for tests never do.
    /// </summary>
    private static int StatusOf(HttpResponse response, Exchange exchange) =>
        exchange.Escaped is { } escaped && !response.HasStarted && response.StatusCode < 400
            ? (escaped as BadHttpRequestException)?.StatusCode ?? StatusCodes.Status500InternalServerError
            : response.StatusCode;
}
