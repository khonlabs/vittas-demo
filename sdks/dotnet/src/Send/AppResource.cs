using System.Diagnostics;
using System.Globalization;
using System.Reflection;
using KhonLabs.VittasSdk.Core;

namespace KhonLabs.VittasSdk.Send;

/// <summary>Which app and which process the data comes from.</summary>
internal static class AppResource
{
    private const string ServiceName = "service.name";
    private const string ServiceVersion = "service.version";
    private const string EnvironmentName = "deployment.environment.name";

    /// <param name="application">The name that the host gives the app, which is the one of its project.</param>
    /// <param name="environment">The environment of the host, such as <c>Production</c>.</param>
    public static IReadOnlyList<KeyValuePair<string, object>> Describe(
        string framework,
        Settings settings,
        string application,
        string environment
    )
    {
        var values = new Dictionary<string, string>
        {
            [ServiceName] = application,
            [EnvironmentName] = environment.ToLowerInvariant(),
            // Every process counts its metrics from zero, so the receiver has to tell them apart. In a container, the
            // number of the process is always the same, and the name of the host says which it is.
            ["service.instance.id"] = $"{Environment.MachineName}:{Environment.ProcessId}",
            ["host.name"] = Environment.MachineName,
            ["process.creation.time"] = StartedAt().ToString("O", CultureInfo.InvariantCulture),
            ["process.runtime.name"] = "dotnet",
            ["process.runtime.version"] = Environment.Version.ToString(),
        };
        foreach (var (name, value) in settings.DeclaredAttributes)
        {
            Set(values, name, value);
        }
        Set(values, ServiceName, settings.Service);
        Set(values, ServiceVersion, settings.Version);
        Set(values, EnvironmentName, settings.Environment);
        Set(values, Names.Framework, framework);
        // Last, because finding the version can mean reading every library. Only when nobody says it.
        if (!values.ContainsKey(ServiceVersion))
        {
            Set(
                values,
                ServiceVersion,
                DeployedVersion.Find(settings, values[EnvironmentName], Assembly.GetEntryAssembly())
            );
        }
        return
        [
            .. values
                .Where(pair => pair.Value.Length > 0)
                .Select(pair => new KeyValuePair<string, object>(pair.Key, pair.Value)),
        ];
    }

    private static void Set(Dictionary<string, string> values, string name, string value)
    {
        if (value.Length > 0)
        {
            values[name] = value;
        }
    }

    private static DateTime StartedAt()
    {
        try
        {
            using var process = Process.GetCurrentProcess();
            return process.StartTime.ToUniversalTime();
        }
        catch (Exception)
        {
            // Some hosts do not let a process look at itself
            return DateTime.UtcNow;
        }
    }
}
