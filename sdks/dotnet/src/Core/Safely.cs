namespace KhonLabs.VittasSdk.Core;

/// <summary>
/// Runs code that only measures. The app has to go on as if the SDK were not there, so a mistake here costs one
/// measurement and never reaches the app.
/// </summary>
internal static class Safely
{
    private static int hasWarned;

    public static void Run(Action work)
    {
        try
        {
            work();
        }
        catch (Exception mistake)
        {
            Report(mistake);
        }
    }

    public static T Get<T>(Func<T> work, T otherwise)
    {
        try
        {
            return work();
        }
        catch (Exception mistake)
        {
            Report(mistake);
            return otherwise;
        }
    }

    public static void Report(Exception mistake)
    {
        if (Interlocked.Exchange(ref hasWarned, 1) == 0)
        {
            Warn($"Could not measure a step. Your app keeps working as usual. Please report this: {TextOf(mistake)}");
        }
    }

    /// <summary>It can be an exception of the app, whose own code makes the text and can fail again.</summary>
    private static string TextOf(Exception mistake)
    {
        try
        {
            return mistake.ToString();
        }
        catch (Exception)
        {
            return mistake.GetType().FullName ?? "an exception without a text";
        }
    }

    /// <summary>Tells the developer about something that they have to act on.</summary>
    public static void Warn(string message)
    {
        try
        {
            // Not the log of the app, because this is about Vittas and can come before the log is ready
            Console.Error.WriteLine($"[vittas] {message}");
        }
        catch (Exception)
        {
            // An app without a terminal may have closed it
        }
    }
}
