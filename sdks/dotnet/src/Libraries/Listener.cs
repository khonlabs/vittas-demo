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
            // The library asks before each event, and outside of a request nobody wants to know
            library.Subscribe(new Events(hear), (_, _, _) => Sdk.Running != null && Place.IsInside);
        }
    }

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
