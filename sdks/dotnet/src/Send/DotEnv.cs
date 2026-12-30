using System.Text.RegularExpressions;

namespace KhonLabs.VittasSdk.Send;

/// <summary>
/// Reads the variables of OpenTelemetry from <c>.env</c>, where the Connect page tells people to put them. .NET does not
/// read that file, so the rest of it is none of our business.
/// </summary>
internal static partial class DotEnv
{
    /// <summary>The value can have quotes around it and a comment behind it, as in <c>NAME='tea house' # the shop</c>.</summary>
    [GeneratedRegex(
        """^\s*(?:export\s+)?(?<name>OTEL_\w+)\s*=\s*(?:(?<quote>["'])(?<text>.*?)\k<quote>|(?<text>[^\s#"'].*?|))\s*(?:(?<=\s)#.*)?$"""
    )]
    private static partial Regex Line { get; }

    public static Dictionary<string, string> Read(string path)
    {
        var variables = new Dictionary<string, string>(StringComparer.Ordinal);
        try
        {
            // One without a length can be a pipe, and reading that would wait until someone writes into it
            foreach (var line in new FileInfo(path) is { Exists: true, Length: > 0 } ? File.ReadLines(path) : [])
            {
                var found = Line.Match(line);
                if (found.Success)
                {
                    variables[found.Groups["name"].Value] = found.Groups["text"].Value;
                }
            }
        }
        catch (Exception missing) when (missing is IOException or UnauthorizedAccessException)
        {
            // Most apps get their variables from the system
        }
        return variables;
    }
}
