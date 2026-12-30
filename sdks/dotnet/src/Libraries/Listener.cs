using System.Diagnostics;
using KhonLabs.VittasSdk.Core;
using KhonLabs.VittasSdk.Send;

namespace KhonLabs.VittasSdk.Libraries;

/// <summary>
/// Hears what libraries tell about their work, each under a name of its own. A library that tells nothing new costs
/// nothing.
/// </summary>
internal sealed class Listener : IObserver<DiagnosticListener>
{
    private static readonly Dictionary<string, Action<string, object?>> Heard = new()
    {
        ["HttpHandlerDiagnosticListener"] = HttpClientSteps.Hear,
        ["SqlClientDiagnosticListener"] = SqlClientSteps.Hear,
        ["Microsoft.EntityFrameworkCore"] = EntityFrameworkSteps.Hear,
    };

    private static int hasStarted;

    /// <summary>Also tells about libraries that are only loaded later.</summary>
    public static void Start()
    {
        if (Interlocked.Exchange(ref hasStarted, 1) == 0)
        {
            DiagnosticListener.AllListeners.Subscribe(new Listener());
        }
    }

    public void OnNext(DiagnosticListener library)
    {
        if (Heard.TryGetValue(library.Name, out var hear))
        {
            library.Subscribe(new Events(hear), (name, _, _) => IsWanted(name));
        }
    }

    /// <summary>
    /// The library asks before each event, and nobody wants to know what starts outside of a request. The end can come from
    /// a thread that belongs to nothing, such as the one that stops a query because it takes too long.
    /// </summary>
    private static bool IsWanted(string name) =>
        Sdk.Running != null
        && (
            Place.IsInside
            || name.EndsWith(".Stop", StringComparison.Ordinal)
            || name.EndsWith("After", StringComparison.Ordinal)
            || name.EndsWith("Error", StringComparison.Ordinal)
            || name.EndsWith("Executed", StringComparison.Ordinal)
            || name.EndsWith("Canceled", StringComparison.Ordinal)
            || name.EndsWith("Disposing", StringComparison.Ordinal)
            || name.EndsWith("Exception", StringComparison.Ordinal)
        );

    public void OnCompleted() { }

    public void OnError(Exception error) { }

    private sealed class Events(Action<string, object?> hear) : IObserver<KeyValuePair<string, object?>>
    {
        public void OnNext(KeyValuePair<string, object?> heard)
        {
            try
            {
                hear(heard.Key, heard.Value);
            }
            catch (Exception mistake)
            {
                Safely.Report(mistake);
            }
        }

        public void OnCompleted() { }

        public void OnError(Exception error) { }
    }
}
