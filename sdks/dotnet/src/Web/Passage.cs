using KhonLabs.VittasSdk.Core;

namespace KhonLabs.VittasSdk.Web;

/// <summary>A function around the rest of a request, such as a middleware or an async filter.</summary>
/// <remarks>
/// It works twice, before it calls the functions behind it and after they return. Those are two steps, so neither of them
/// counts the time of the others. The second one is only sent when it did something.
/// </remarks>
internal sealed class Passage
{
    private readonly RequestTrace trace;
    private readonly StepOptions afterwards;
    private Step step;
    private bool hasGoneOn;

    /// <summary>What went wrong in the functions behind this one, which passes through it on the way out.</summary>
    private Exception? passing;

    public Passage(RequestTrace trace, object middleware, StepOptions options, StepOptions afterwards)
    {
        this.trace = trace;
        this.afterwards = afterwards;
        Middleware = middleware;
        step = trace.Begin(options);
    }

    /// <summary>What this is a passage through.</summary>
    public object Middleware { get; }

    /// <summary>It calls the functions behind it.</summary>
    public void GoOn()
    {
        hasGoneOn = true;
        trace.End(step);
    }

    /// <summary>The functions behind it have returned.</summary>
    public void ComeBack(Exception? thrown)
    {
        passing = thrown;
        step = trace.Begin(afterwards);
    }

    public void Leave(Exception? thrown)
    {
        // Who answered the request is worth knowing, however fast it was
        if (!hasGoneOn)
        {
            step.Keep();
        }
        var isPassing = thrown != null && passing != null && Causes.IsSame(thrown, passing);
        trace.End(step, thrown == null || isPassing ? null : Failure.Of(thrown));
    }
}
