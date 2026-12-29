using System.Diagnostics;
using KhonLabs.VittasSdk.Core;

namespace KhonLabs.VittasSdk.Web;

/// <summary>
/// A call of gRPC answers 200 also when it failed. The library writes how it ended into the activity of the request.
/// </summary>
internal static class GrpcStatus
{
    /// <summary>Those that say that the app is at fault, and not the caller.</summary>
    private static readonly Dictionary<string, string> Failures = new()
    {
        ["2"] = "Unknown",
        ["4"] = "DeadlineExceeded",
        ["12"] = "Unimplemented",
        ["13"] = "Internal",
        ["14"] = "Unavailable",
        ["15"] = "DataLoss",
    };

    public static Failure? FailureIn(Activity? request)
    {
        foreach (var (name, value) in request?.TagObjects ?? [])
        {
            if (name == "grpc.status_code" && Failures.TryGetValue($"{value}", out var status))
            {
                return Failure.Without($"gRPC {status}", "", _ => false);
            }
        }
        return null;
    }
}
