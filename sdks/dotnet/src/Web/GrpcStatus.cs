using System.Diagnostics;
using KhonLabs.VittasSdk.Core;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;

namespace KhonLabs.VittasSdk.Web;

/// <summary>A call of gRPC answers 200 also when it failed, and says after the answer how it ended.</summary>
internal static class GrpcStatus
{
    private const string Status = "grpc-status";
    private const string DeadlineExceeded = "4";

    /// <summary>Those that say that the app is at fault, and not the caller.</summary>
    private static readonly Dictionary<string, string> Failures = new()
    {
        ["2"] = "Unknown",
        [DeadlineExceeded] = "DeadlineExceeded",
        ["12"] = "Unimplemented",
        ["13"] = "Internal",
        ["14"] = "Unavailable",
        ["15"] = "DataLoss",
    };

    /// <param name="request">The library writes it there too, but not always the one that the caller got.</param>
    /// <param name="hasLeft">Only a caller who has waited for too long is told so after it is gone.</param>
    public static Failure? FailureIn(HttpContext context, Activity? request, bool hasLeft)
    {
        var trailers = context.Features.Get<IHttpResponseTrailersFeature>()?.Trailers;
        var told = trailers?.ContainsKey(Status) == true ? trailers : context.Response.Headers;
        var status = $"{told[Status]}";
        if (status.Length == 0)
        {
            status = $"{request?.GetTagItem("grpc.status_code")}";
        }
        return Failures.TryGetValue(status, out var name) && (!hasLeft || status == DeadlineExceeded)
            ? Failure.Without($"gRPC {name}", Uri.UnescapeDataString($"{told["grpc-message"]}"), _ => false)
            : null;
    }
}
