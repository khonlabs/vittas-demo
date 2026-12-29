namespace KhonLabs.VittasSdk.Core;

/// <summary>What the caller of a request or job got.</summary>
internal enum Outcome
{
    /// <summary>The work goes on after the caller got its answer, or nobody asked for it.</summary>
    Unknown,
    Succeeded,

    /// <summary>The app works correctly, and says that the caller made a mistake.</summary>
    Rejected,
    Failed,

    /// <summary>The caller did not wait for the answer.</summary>
    Abandoned,
}

internal static class Outcomes
{
    public static Outcome Of(int status) =>
        status switch
        {
            >= 500 => Outcome.Failed,
            >= 400 => Outcome.Rejected,
            _ => Outcome.Succeeded,
        };
}
