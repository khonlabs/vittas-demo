namespace KhonLabs.VittasSdk.Core;

/// <summary>What some code of the app belongs to: a step, or a request that is between its steps.</summary>
internal interface IPlace
{
    Step Step { get; }
}

/// <summary>
/// Knows what the running code belongs to, also after an <c>await</c> and in a task that it started.
/// </summary>
/// <remarks>
/// This is not <c>Activity.Current</c>, which belongs to the app and its own OpenTelemetry. It never holds an
/// <c>HttpContext</c>, because a timer that a request starts keeps what is in here for as long as it runs.
/// </remarks>
internal static class Place
{
    private static readonly AsyncLocal<IPlace?> Here = new();

    public static IPlace? Current
    {
        get => Here.Value;
        set => Here.Value = value;
    }

    /// <summary>Nothing for work that goes on long after its request has ended, which is alone by then.</summary>
    public static Step Step => Here.Value?.Step is { Entry: { IsLongOver: false } } step ? step : Step.None;

    public static bool IsInside => Step != Step.None;
}
