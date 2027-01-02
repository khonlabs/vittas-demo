using System.Globalization;

namespace KhonLabs.VittasSdk.Send;

/// <summary>
/// What is known about one receiver. Reports when it starts to fail and when it works again, not on every batch, which
/// would bury the app's own log.
/// </summary>
/// <remarks>Only the thread that sends calls the methods. Others may read <see cref="IsAway"/>.</remarks>
internal sealed class Connection(string target, Action<string> warn)
{
    private static readonly int Signals = Enum.GetValues<Signal>().Length;

    /// <summary>Some proxies, such as Traefik, answer this while the service behind them restarts.</summary>
    private const int NotFound = 404;
    private const int TooManyRequests = 429;

    /// <summary>
    /// A mistake of Vittas, which it would make again with the same data, so this is a refusal. The numbers after it are
    /// about proxies and restarts.
    /// </summary>
    private const int InternalError = 500;

    /// <summary>Within the seconds that a restart of Vittas takes. Nobody has to know about those.</summary>
    private const int MinorFailures = 2;

    /// <param name="Status">What was answered, or 0.</param>
    /// <param name="Everything">
    /// The other kinds of data cannot get through either, so there is no point in saying it three times.
    /// </param>
    /// <param name="Passing">The same data may get through later.</param>
    private sealed record Trouble(int Status, string Message, bool Everything, bool Passing)
    {
        /// <summary>
        /// Vittas answers, and does not want this data, such as a body that is too large. The next batch can be fine, and
        /// then another one is refused again.
        /// </summary>
        public bool IsRefusal => !Everything && !Passing;
    }

    /// <summary>What people have been told about.</summary>
    private readonly Trouble?[] troubles = new Trouble?[Signals];
    private readonly int[] failures = new int[Signals];

    /// <summary>
    /// The statuses of refusals that people have been told about. They are told once, or an app would repeat them as long
    /// as it runs.
    /// </summary>
    private readonly HashSet<int> refusals = [];

    /// <summary>The last try of any kind failed in a way that the others would too.</summary>
    private bool isUnreachable;

    /// <summary>How many items found no room since everything worked the last time.</summary>
    private long lost;

    private Trouble Explain(Signal signal, int status, string? reason) =>
        status switch
        {
            0 => new(
                status,
                $"Cannot send data to {target}. {reason ?? "Check that Vittas is running and the address is right."}"
                    + " Your app keeps working as usual.",
                true,
                true
            ),
            401 or 403 => new(
                status,
                "The API key is wrong or has been revoked. Find the key on your project's Connect page.",
                true,
                false
            ),
            TooManyRequests or > InternalError => new(
                status,
                $"Vittas at {target} is busy or restarting. The data is kept and sent again until it gets through."
                    + " Your app keeps working as usual.",
                true,
                true
            ),
            _ => new(
                status,
                $"{target} answered HTTP {status} instead of accepting {signal.Id()}",
                false,
                status == NotFound
            ),
        };

    /// <summary>
    /// The last try did not get through, so the app should not wait for the next one when it ends.
    /// </summary>
    public bool IsAway(Signal signal) =>
        Volatile.Read(ref isUnreachable) || Volatile.Read(ref failures[(int)signal]) > 0 || IsKnown(signal);

    /// <summary>How often the data of this kind was tried in vain.</summary>
    public int FailuresOf(Signal signal) => failures[(int)signal];

    private bool IsKnown(Signal signal) =>
        troubles[(int)signal] != null || troubles.Any(trouble => trouble is { Everything: true });

    /// <summary>
    /// Takes what the receiver answered, and says whether the same data is worth sending again.
    /// </summary>
    /// <param name="status">0 when there was no answer.</param>
    /// <param name="reason">Why there was none, if anyone knows.</param>
    public bool Answered(Signal signal, int status, string? reason = null)
    {
        if (status is >= 200 and < 300)
        {
            Worked(signal);
            return false;
        }
        var trouble = Explain(signal, status, reason);
        Volatile.Write(ref isUnreachable, trouble.Everything);
        if (trouble.IsRefusal)
        {
            Volatile.Write(ref failures[(int)signal], 0);
            if (refusals.Add(status))
            {
                warn(trouble.Message);
            }
            return false;
        }
        var count = failures[(int)signal] + 1;
        Volatile.Write(ref failures[(int)signal], count);
        if (!trouble.Passing || count > MinorFailures)
        {
            // The same answer for another kind of data has the same cause
            var isNew = !IsKnown(signal) && !troubles.Any(known => known?.Status == status);
            troubles[(int)signal] = trouble;
            if (isNew)
            {
                warn(trouble.Message);
            }
        }
        return trouble.Passing;
    }

    private void Worked(Signal signal)
    {
        var wasKnown = IsKnown(signal);
        Volatile.Write(ref isUnreachable, false);
        Volatile.Write(ref failures[(int)signal], 0);
        for (var index = 0; index < Signals; index++)
        {
            if (index == (int)signal || troubles[index] is { Everything: true })
            {
                troubles[index] = null;
            }
        }
        if (wasKnown && troubles.All(trouble => trouble == null))
        {
            warn(
                lost == 0
                    ? "Sending data works again"
                    : string.Create(
                        CultureInfo.InvariantCulture,
                        $"Sending data works again, and {lost:N0} steps, lines or numbers are lost"
                    )
            );
            lost = 0;
        }
    }

    public void HasDropped(long count)
    {
        if (count > 0 && lost == 0)
        {
            warn(
                $"More data is waiting for {target} than the app should keep in memory, so new data is dropped for now"
            );
        }
        lost += count;
    }
}
