using System.Reflection;
using KhonLabs.VittasSdk.Core;
using KhonLabs.VittasSdk.Metrics;

namespace KhonLabs.VittasSdk.Send;

/// <summary>
/// Runs once for the whole process, also when a test starts many apps in it. Before it runs, nothing is measured.
/// </summary>
internal static class Sdk
{
    public static readonly string Version =
        typeof(Sdk).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "";

    private static readonly Lock Starting = new();
    private static Sending? running;
    private static bool hasWarned;

    /// <summary>Where data goes, or nothing when nothing is measured.</summary>
    public static Sending? Running => Volatile.Read(ref running);

    /// <summary>
    /// Starts sending. Measuring must never stop an app from starting, so wrong settings only cause a warning and the app
    /// runs unmeasured.
    /// </summary>
    /// <returns>Whether data is sent.</returns>
    public static bool Start(string framework, Settings settings, string application, string environment)
    {
        lock (Starting)
        {
            if (running != null)
            {
                return true;
            }
            try
            {
                if (settings.IsDisabled)
                {
                    return false;
                }
                if (settings.ApiKey.Length == 0)
                {
                    WarnOnce(
                        "No API key is set, so nothing is sent."
                            + " Set the variables from the Connect page, or put them into .env"
                    );
                    return false;
                }
                var app = AppResource.Describe(framework, settings, application, environment);
                var pipeline = new Pipeline(settings, app, Meters.Read, Meters.LookAtProcess);
                pipeline.Start();
                Use(new Sending(framework, settings, pipeline));
                // For an app that ends without stopping its host
                AppDomain.CurrentDomain.ProcessExit += (_, _) =>
                {
                    if (!pipeline.HasGivenUp)
                    {
                        Flush();
                    }
                };
                return true;
            }
            catch (Exception mistake)
            {
                WarnOnce($"Could not start. Your app keeps running without sending anything: {mistake.Message}");
                return false;
            }
        }
    }

    private static void WarnOnce(string message)
    {
        if (!hasWarned)
        {
            hasWarned = true;
            Safely.Warn(message);
        }
    }

    public static void Use(Sending? sending) => Volatile.Write(ref running, sending);

    /// <summary>Sends everything that is waiting. Takes at most two seconds.</summary>
    public static void Flush() => Safely.Run(() => Running?.Pipeline.Flush());
}

/// <summary>Takes what is measured.</summary>
internal sealed class Sending(string framework, Settings settings, Pipeline pipeline) : IStepSink
{
    public string Framework => framework;
    public Settings Settings => settings;
    public Pipeline Pipeline => pipeline;

    public void Add(Step step, bool isEntry) => pipeline.Add(Signal.Traces, new PackedStep(step, framework), isEntry);
}
