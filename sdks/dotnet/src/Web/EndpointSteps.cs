using System.Diagnostics;
using System.Reflection;
using System.Runtime.CompilerServices;
using KhonLabs.VittasSdk.Core;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Abstractions;

namespace KhonLabs.VittasSdk.Web;

/// <summary>Measures the function at the end of the pipeline that answers a request.</summary>
/// <remarks>
/// ASP.NET Core compiles a minimal API into one function that reads its arguments, calls it and writes what it returns.
/// Taking that apart would change how it answers, so all of it is one step. Controllers tell what they do themselves.
/// </remarks>
internal sealed class EndpointSteps(RequestDelegate middleware)
{
    private static readonly StepOptions Nothing = new("", Layer.Handler, "");

    /// <summary>What was made of each endpoint. One that the app removes is forgotten.</summary>
    private static readonly ConditionalWeakTable<Endpoint, StepOptions> Known = [];

    [StackTraceHidden]
    public Task Run(HttpContext context)
    {
        if (Exchange.Of(context) is not { } exchange || context.GetEndpoint() is not { } endpoint)
        {
            return middleware(context);
        }
        var trace = exchange.Trace;
        var options = Safely.Get(() => Known.GetValue(endpoint, Describe), Nothing);
        var step = options == Nothing ? null : Safely.Get(() => trace.Begin(options), null);
        return Work.Run(
            trace,
            [StackTraceHidden] () => middleware(context),
            thrown =>
            {
                if (step != null)
                {
                    trace.End(step, thrown == null ? null : Failure.Of(thrown));
                }
                else
                {
                    exchange.Action.End(thrown);
                }
            }
        );
    }

    private static StepOptions Describe(Endpoint endpoint)
    {
        var metadata = endpoint.Metadata;
        if (metadata.GetMetadata<ActionDescriptor>() != null)
        {
            return Nothing;
        }
        if (GrpcMethodIn(metadata) is { } call)
        {
            return new StepOptions(call, Layer.Handler, "gRPC method");
        }
        var method = metadata.GetMetadata<MethodInfo>();
        var name = method == null ? null : WebNames.NameOf(method);
        var isFramework = WebNames.IsFramework(method?.DeclaringType);
        return name == null || isFramework
            ? new StepOptions(isFramework ? endpoint.DisplayName ?? "endpoint" : "route handler", Layer.Handler, "endpoint")
            : new StepOptions(name, Layer.Handler, "endpoint").In(method!.DeclaringType!.Namespace);
    }

    /// <summary>Such as <c>/shop.Orders/Create</c>. The library is one of the app, so its classes cannot be named here.</summary>
    private static string? GrpcMethodIn(EndpointMetadataCollection metadata)
    {
        var found = metadata.FirstOrDefault(each => each.GetType().FullName == "Grpc.AspNetCore.Server.GrpcMethodMetadata");
        var method = found?.GetType().GetProperty("Method")?.GetValue(found);
        return method?.GetType().GetProperty("FullName")?.GetValue(method) as string;
    }
}
