namespace KhonLabs.VittasSdk.Clean;

/// <summary>What is left of a URL without its query, its user and the ids in its path.</summary>
/// <param name="Url">Such as <c>https://api.bank.com/charges/:id</c>.</param>
/// <param name="Target">The same without the scheme.</param>
internal sealed record Address(string Url, string Target)
{
    /// <summary>
    /// Keeps only the shape of the path, because addresses of external services often contain keys.
    /// </summary>
    public static Address Of(Uri uri)
    {
        var host = uri.IsDefaultPort || uri.Port < 0 ? uri.Host : $"{uri.Host}:{uri.Port}";
        var target = host + ShapeOf(uri.AbsolutePath);
        return new Address($"{uri.Scheme}://{target}", target);
    }

    /// <summary>Such as <c>/orders/:id</c>.</summary>
    public static string ShapeOf(string path)
    {
        var segments = path.Split('/');
        for (var index = 0; index < segments.Length; index++)
        {
            if (IsVariable(segments[index]))
            {
                segments[index] = ":id";
            }
        }
        return string.Join('/', segments);
    }

    /// <summary>Parts of a path that are ids, keys or emails, such as <c>/bot&lt;token&gt;/sendMessage</c>.</summary>
    private static bool IsVariable(string segment)
    {
        var digits = segment.Count(char.IsAsciiDigit);
        return digits > 0 && (digits == segment.Length || segment.Length >= 8)
            || segment.Length >= 32
            || segment.Contains('@')
            || segment.Contains("%40", StringComparison.Ordinal);
    }
}
