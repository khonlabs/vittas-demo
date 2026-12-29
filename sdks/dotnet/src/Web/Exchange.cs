using KhonLabs.VittasSdk.Core;
using Microsoft.AspNetCore.Http;

namespace KhonLabs.VittasSdk.Web;

/// <summary>One request and what the app made of it so far.</summary>
/// <remarks>
/// It lives in the features of the request, which the server clears before the next one. It never knows the
/// <c>HttpContext</c>, because the server uses that again for another request while work that this one left behind goes on.
/// </remarks>
internal sealed class Exchange(RequestTrace trace)
{
    private readonly Stack<Passage> passages = [];
    private long written;
    private bool isAlreadyOver;

    public RequestTrace Trace => trace;
    public ActionSteps Action { get; } = new(trace);

    /// <summary>The pattern of the first endpoint that was found. The page for an error can have another one.</summary>
    public string? Route { get; set; }
    public bool HasRoute { get; set; }

    /// <summary>The app did not make an answer of what it threw.</summary>
    public Exception? Escaped { get; set; }

    /// <summary>What the server cancels when the caller leaves. The app can put a token of its own in its place.</summary>
    public CancellationToken Caller { get; init; }

    /// <summary>The caller was gone before the app was done.</summary>
    public bool HasLeft { get; set; }

    /// <summary>The answer is a connection that stays open, so its bytes are none of an answer.</summary>
    public bool IsConnection { get; set; }

    public long Written => Volatile.Read(ref written);

    /// <summary>Nothing for a request that is not measured.</summary>
    public static Exchange? Of(HttpContext context) => context.Features.Get<Exchange>();

    public void Wrote(long size) => Interlocked.Add(ref written, size);

    public bool IsOver
    {
        get
        {
            lock (passages)
            {
                return isAlreadyOver;
            }
        }
    }

    /// <summary>Says yes only once.</summary>
    public bool End()
    {
        lock (passages)
        {
            var isFirst = !isAlreadyOver;
            isAlreadyOver = true;
            return isFirst;
        }
    }

    /// <summary>The request enters a middleware.</summary>
    public Passage Enter(object middleware, StepOptions options, StepOptions afterwards)
    {
        var passage = new Passage(trace, middleware, options, afterwards);
        lock (passages)
        {
            passages.Push(passage);
        }
        return passage;
    }

    /// <summary>
    /// The passage that calls the middleware behind it now. An error page sends the request through some of them again.
    /// </summary>
    public Passage? Of(object middleware)
    {
        lock (passages)
        {
            return passages.FirstOrDefault(passage => passage.Middleware == middleware);
        }
    }

    public void Leave(Passage passage, Exception? thrown)
    {
        lock (passages)
        {
            while (passages.Contains(passage))
            {
                passages.Pop();
            }
        }
        passage.Leave(thrown);
    }
}
