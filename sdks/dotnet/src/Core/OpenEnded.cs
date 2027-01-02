namespace KhonLabs.VittasSdk.Core;

/// <summary>
/// Answers that go on until someone ends them, such as server-sent events. Their end says nothing about how long the caller
/// waited, so the request says when the answer began.
/// </summary>
/// <remarks>The SDK of every language works it out like this, and proves it with <c>sdks/open-ended.json</c>.</remarks>
internal static class OpenEnded
{
    private static readonly HashSet<string> Types = new(StringComparer.OrdinalIgnoreCase)
    {
        "text/event-stream",
        "application/x-ndjson",
        "application/ndjson",
        "application/jsonl",
        "application/jsonlines",
        "application/x-jsonlines",
        "application/json-seq",
        "application/stream+json",
        "multipart/x-mixed-replace",
    };

    private const int SwitchingProtocols = 101;

    /// <summary>An answer that is only sent in parts, such as a page or a file, is not open-ended.</summary>
    public static bool Is(string? contentType) => contentType != null && Types.Contains(contentType.Split(';', 2)[0].Trim());

    /// <summary>When the answer began, in milliseconds since the request started, or nothing for any other answer.</summary>
    /// <remarks>
    /// A GET is a subscription, and nothing may happen for hours after the app has accepted it. Every other method asks for
    /// something, such as a tool of an MCP server, and some apps send the headers before they start to work on it.
    /// </remarks>
    /// <param name="headers">When they went out, or nothing when they never did.</param>
    /// <param name="firstPart">The same for the first part of the body that was not empty.</param>
    public static double? AnsweredMs(
        string method,
        int? status,
        string? contentType,
        double? headers,
        double? firstPart,
        double end
    )
    {
        var isAccepted = status == SwitchingProtocols;
        if (!isAccepted && !Is(contentType))
        {
            return null;
        }
        var began = isAccepted || method is "GET" or "HEAD" ? headers : firstPart;
        return Math.Min(began ?? end, end);
    }
}
