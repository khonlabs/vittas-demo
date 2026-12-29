using System.Reflection;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace KhonLabs.VittasSdk.Send;

/// <summary>
/// What a deploy runs: the commit, or an ID made from the libraries of the app when there is no commit to find. Few apps
/// raise their own version every time, so either says more about what changed.
/// </summary>
internal static partial class DeployedVersion
{
    /// <summary>Where a host tells the app which commit it runs.</summary>
    private static readonly string[] CommitVariables =
    [
        "SOURCE_COMMIT", // Coolify
        "RAILWAY_GIT_COMMIT_SHA",
        "RENDER_GIT_COMMIT",
        "HEROKU_BUILD_COMMIT",
        "HEROKU_SLUG_COMMIT",
    ];

    /// <summary>A host may also say something like <c>HEAD</c>, which is the same after every deploy.</summary>
    [GeneratedRegex(@"^[\da-f]{7,64}\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Commit { get; }

    /// <summary>As long as GitHub and <c>git log --oneline</c> show it.</summary>
    private const int Short = 7;

    public static string Find(Settings settings, string environment, Assembly? app)
    {
        foreach (var name in CommitVariables)
        {
            var value = settings.Variable(name);
            if (Commit.IsMatch(value))
            {
                return value[..Short];
            }
        }
        var own = app?.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "";
        // .NET writes the commit behind the version of the project when it was built where git is
        var plus = own.IndexOf('+');
        // Every change on a developer's machine would look like a deploy
        if (IsDeployed(settings, environment))
        {
            var commit = own[(plus + 1)..];
            return plus >= 0 && Commit.IsMatch(commit) ? commit[..Short] : HashOf(AppContext.BaseDirectory);
        }
        return plus < 0 ? own : own[..plus];
    }

    private static bool IsDeployed(Settings settings, string environment) =>
        environment.ToLowerInvariant() switch
        {
            "production" or "prod" => true,
            "development" or "dev" or "local" or "test" => false,
            _ => settings.Variable("DOTNET_RUNNING_IN_CONTAINER") == "true",
        };

    /// <summary>
    /// The compiler gives each library an ID that is the same for the same source. A library that cannot be read counts
    /// with its size.
    /// </summary>
    public static string HashOf(string folder)
    {
        try
        {
            var parts = new StringBuilder();
            foreach (var path in Directory.EnumerateFiles(folder, "*.dll").Order(StringComparer.Ordinal))
            {
                parts.Append(Path.GetFileName(path)).Append(':').Append(IdOf(path)).Append('\n');
            }
            if (parts.Length == 0)
            {
                // Published as a single file
                return Environment.ProcessPath is { } program ? $"build {Hash(File.ReadAllBytes(program))}" : "";
            }
            return $"build {Hash(Encoding.UTF8.GetBytes(parts.ToString()))}";
        }
        catch (Exception unreadable) when (unreadable is IOException or UnauthorizedAccessException)
        {
            return "";
        }
    }

    private static string Hash(byte[] bytes) => Convert.ToHexStringLower(SHA256.HashData(bytes))[..Short];

    private static string IdOf(string path)
    {
        using var file = File.OpenRead(path);
        try
        {
            using var library = new PEReader(file);
            var metadata = library.GetMetadataReader();
            return metadata.GetGuid(metadata.GetModuleDefinition().Mvid).ToString();
        }
        catch (Exception native) when (native is BadImageFormatException or InvalidOperationException)
        {
            return $"{new FileInfo(path).Length}";
        }
    }
}
