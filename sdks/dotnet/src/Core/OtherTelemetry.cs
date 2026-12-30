using System.Diagnostics;

namespace KhonLabs.VittasSdk.Core;

/// <summary>What else measures the app. Its activities and what it tells other services are its own.</summary>
internal static class OtherTelemetry
{
    private static readonly Lazy<bool> Found = new(() =>
        AppDomain.CurrentDomain.GetAssemblies().Any(library => library.GetName().Name == "OpenTelemetry")
    );

    /// <summary>The app has OpenTelemetry. That is loaded while the app starts, so before the first request comes.</summary>
    public static bool IsThere => Found.Value;

    /// <summary>
    /// It asked .NET for this activity, and so decided whether others should keep the trace. One that .NET makes on its
    /// own has a source without a name.
    /// </summary>
    public static bool HasDecided(Activity? activity) => IsThere && activity is { Source.Name.Length: > 0 };
}
