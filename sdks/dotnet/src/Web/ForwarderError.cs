using System.Reflection;
using KhonLabs.VittasSdk.Core;
using Microsoft.AspNetCore.Http;

namespace KhonLabs.VittasSdk.Web;

/// <summary>
/// The proxy YARP answers 502 or 504 when the service behind it does not answer, and keeps the exception to itself.
/// </summary>
internal static class ForwarderError
{
    /// <summary>
    /// The library is one of the app, so its class only has a name here. The whole name next to the property says what a
    /// trimmed app has to keep.
    /// </summary>
    private static readonly Lazy<PropertyInfo?> Thrown = new(() =>
        Type.GetType("Yarp.ReverseProxy.Forwarder.IForwarderErrorFeature, Yarp.ReverseProxy")?.GetProperty("Exception")
    );

    public static Failure? In(HttpContext context) =>
        context.Response.StatusCode >= 500
        && Thrown.Value is { DeclaringType: { } feature } exception
        && context.Features[feature] is { } told
        && exception.GetValue(told) is Exception thrown
            ? Failure.Of(thrown)
            : null;
}
