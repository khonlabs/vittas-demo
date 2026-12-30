using System.Diagnostics;
using KhonLabs.VittasSdk.Clean;
using KhonLabs.VittasSdk.Core;
using KhonLabs.VittasSdk.Send;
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
    /// A connection that stays open for hours is no slow request. It ends as one when the app has accepted it.
    /// </summary>
    private static Task OnStarting(object state)
    {
        var (context, exchange) = ((HttpContext, Exchange))state;
        Safely.Run(() =>
        {
            var isUpgraded =
                context.Response.StatusCode == StatusCodes.Status101SwitchingProtocols
                || HttpMethods.IsConnect(context.Request.Method) && context.Response.StatusCode < 300;
            if (isUpgraded || exchange.IsConnection || exchange.Trace.Entry.StaysOpen)
            {
                exchange.IsConnection = true;
                End(context, exchange);
            }
        });
        return Task.CompletedTask;
    }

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
        exchange.HasLeft = exchange.Caller.IsCancellationRequested && !hasAll;
        if (thrown != null)
        {
            exchange.Escaped = thrown;
            if (exchange.IsOver)
            {
                // The connection was open already, so its request was sent long ago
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
        // One that was refused, such as by a server that does not know the caller, is an answer like any other
        if (exchange.IsConnection && exchange.Escaped == null && context.Response.StatusCode < 400)
        {
            exchange.Trace.End(new RequestTrace.Answer(method, exchange.Route, null, null, false));
            exchange.Trace.LetGo();
            return;
        }
        if ((GrpcStatus.FailureIn(context, Activity.Current, exchange.HasLeft) ?? ForwarderError.In(context)) is { } failure)
        {
            exchange.Trace.Fail(failure);
        }
        exchange.Trace.End(
            new RequestTrace.Answer(
                method,
                exchange.Route,
                StatusOf(context.Response, exchange),
                // An answer to HEAD tells how long the body would be, and leaves it out
                HttpMethods.IsHead(method) ? 0 : exchange.Written,
                exchange.HasLeft
            )
        );
    }

    /// <summary>
    /// The server answers for an app that did not, and may only do so after this. Some servers for tests never do.
    /// </summary>
    private static int StatusOf(HttpResponse response, Exchange exchange) =>
        exchange.Escaped is { } escaped && !response.HasStarted && response.StatusCode < 400
            ? (escaped as BadHttpRequestException)?.StatusCode ?? StatusCodes.Status500InternalServerError
            : response.StatusCode;
}
