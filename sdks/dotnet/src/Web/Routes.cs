using System.Text;
using KhonLabs.VittasSdk.Clean;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Metadata;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.Routing.Patterns;

namespace KhonLabs.VittasSdk.Web;

/// <summary>Finds the pattern of a request, such as <c>/orders/{id}</c>.</summary>
internal static class Routes
{
    public static string? Of(HttpContext context, Endpoint endpoint)
    {
        // Files have an endpoint for each of them, and the page for everything else has one that is none of its own
        if (endpoint is not RouteEndpoint route || IsForFiles(route))
        {
            return null;
        }
        var pattern = PatternOf(route.RoutePattern);
        if (pattern == "/" && context.Request.Path.Value?.Trim('/').Length > 0)
        {
            // It was not found by its address, such as the answer to a version of an API that does not exist
            return null;
        }
        // The address of an app that runs under a path of its own. A tenant can have its ID in there.
        var prefix = Address.ShapeOf(context.Request.PathBase.Value ?? "").ToLowerInvariant();
        return pattern == "/" && prefix.Length > 0 ? prefix : prefix + pattern;
    }

    private static bool IsForFiles(RouteEndpoint route) =>
        route.Metadata.GetMetadata<Microsoft.AspNetCore.StaticAssets.StaticAssetDescriptor>() != null
        || route.Metadata.Any(each => each.GetType().Name == "FallbackMetadata");

    private static string PatternOf(RoutePattern pattern)
    {
        var text = pattern.RawText?.TrimStart('~') ?? "";
        text = text.StartsWith('/') ? text : $"/{text}";
        // One pattern such as `{controller=Home}/{action=Index}` is used for every controller, and names none of them
        if (!pattern.Parameters.Any(parameter => IsPlace(pattern, parameter.Name)))
        {
            return text;
        }
        var filled = new StringBuilder();
        foreach (var segment in pattern.PathSegments)
        {
            filled.Append('/');
            foreach (var part in segment.Parts)
            {
                filled.Append(
                    part switch
                    {
                        RoutePatternLiteralPart literal => literal.Content,
                        RoutePatternSeparatorPart separator => separator.Content,
                        RoutePatternParameterPart parameter when IsPlace(pattern, parameter.Name) =>
                            pattern.RequiredValues[parameter.Name],
                        RoutePatternParameterPart parameter => $"{{{parameter.Name}{(parameter.IsOptional ? "?" : "")}}}",
                        _ => "",
                    }
                );
            }
        }
        return filled.Length == 0 ? "/" : filled.ToString();
    }

    /// <summary>Whether a parameter names the controller, and not something that the caller wants.</summary>
    private static bool IsPlace(RoutePattern pattern, string name) =>
        pattern.RequiredValues.TryGetValue(name, out var value) && value is string { Length: > 0 };
}
