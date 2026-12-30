using KhonLabs.VittasSdk.Core;

namespace KhonLabs.VittasSdk.GraphQL;

/// <summary>Work of the GraphQL server that belongs to a step until it is over.</summary>
/// <remarks>
/// The server starts and ends it in one <c>async</c> method, so what is set here is only seen by the work itself.
/// </remarks>
internal sealed class Scope : IPlace, IDisposable
{
    /// <summary>What an event gives that no step is made of. The server does not accept nothing.</summary>
    public static readonly IDisposable None = new Scope(Step.None, null);

    private readonly IPlace? before;
    private readonly Action<Scope>? over;

    private Scope(Step step, Action<Scope>? over)
    {
        Step = step;
        this.over = over;
        before = Place.Current;
    }

    public Step Step { get; }

    /// <summary>What went wrong first.</summary>
    public Failure? Failure { get; set; }

    /// <summary>What a resolver threw, before the app made something else of it.</summary>
    public Exception? Thrown { get; set; }

    public static IDisposable Start(Step step, Action<Scope> over)
    {
        if (step == Step.None)
        {
            return None;
        }
        var scope = new Scope(step, over);
        Place.Current = scope;
        return scope;
    }

    public void Dispose()
    {
        if (over == null)
        {
            return;
        }
        Safely.Run(() =>
        {
            Place.Current = before;
            over(this);
        });
    }
}
