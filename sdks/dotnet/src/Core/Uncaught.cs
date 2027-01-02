using System.Diagnostics;
using System.Runtime.CompilerServices;
using KhonLabs.VittasSdk.Send;

namespace KhonLabs.VittasSdk.Core;

/// <summary>Exceptions that no code of the app caught.</summary>
internal static class Uncaught
{
    private static int isWatching;

    /// <summary>The host can throw an exception again that it told about, and then that ends the process.</summary>
    private static readonly ConditionalWeakTable<Exception, string> ToldByHost = [];

    /// <summary>The process ends as it does without the SDK, after the exception was sent.</summary>
    public static void Watch()
    {
        if (Interlocked.Exchange(ref isWatching, 1) != 0)
        {
            return;
        }
        // Both can come on a thread where another exception ends the process, and reading one runs code of the app
        AppDomain.CurrentDomain.UnhandledException += (_, ended) =>
            Safely.Run(() =>
            {
                if (ended.ExceptionObject is Exception thrown)
                {
                    if (!IsToldByHost(thrown))
                    {
                        Record("App process", thrown);
                    }
                    Sdk.Flush();
                }
            });
        // .NET goes on after a task that nobody waited for has failed, and tells nobody else
        TaskScheduler.UnobservedTaskException += (_, forgotten) =>
            Safely.Run(() =>
            {
                // The libraries of .NET leave some behind themselves, such as attempts to connect that lost a race
                foreach (var thrown in forgotten.Exception.Flatten().InnerExceptions.Where(Causes.HasCodeOfApp))
                {
                    Record("Task that nobody waited for", thrown);
                }
            });
    }

    /// <summary>
    /// The host stops the app, or goes on without the part that failed. The app sees neither, and it can catch what the
    /// host throws at the end.
    /// </summary>
    public static void RecordOfHost(string name, Exception thrown)
    {
        if (ToldByHost.TryAdd(thrown, name))
        {
            Record(name, thrown);
        }
    }

    private static bool IsToldByHost(Exception thrown) =>
        ToldByHost.TryGetValue(thrown, out _)
        || thrown is AggregateException several && several.InnerExceptions.All(IsToldByHost);

    /// <summary>Goes under the request or job of the running code, if there is one.</summary>
    public static void Record(string name, Exception thrown) =>
        Safely.Run(() =>
        {
            if (Sdk.Running is not { } sending)
            {
                return;
            }
            var options = new StepOptions(name, Layer.Provider, "process", [new(Names.Uncaught, true)]);
            var step = Step.Start(options);
            if (step == Step.None)
            {
                var alone = new Entry(sending, ActivityTraceId.CreateRandom());
                step = Step.StartEntry(options, alone, ActivitySpanId.CreateRandom(), default);
            }
            var exception = Failure.Describe(thrown);
            step.Mark(new Problem(exception.Type, exception.Message, true), exception);
            step.Keep();
            step.End();
        });
}
