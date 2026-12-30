using System.Diagnostics;
using System.Net.Http;
using KhonLabs.VittasSdk.Clean;
using KhonLabs.VittasSdk.Core;

namespace KhonLabs.VittasSdk.Libraries;

/// <summary>Measures requests to other services, with whatever library the app sends them, as long as it uses HttpClient.</summary>
/// <remarks>
/// .NET itself writes the header that connects both services, with the ID of its own activity. The step takes that ID, so
/// nothing has to change in the request.
/// </remarks>
internal static class HttpClientSteps
{
    private const string Request = "System.Net.Http.HttpRequestOut";

    /// <summary>Where the activity keeps the step.</summary>
    private const string Key = "vittas.step";

    /// <summary>Tells our header from one of the app when a request is sent once more.</summary>
    private static readonly HttpRequestOptionsKey<bool> IsOurs = new("vittas.traceparent");

    public static void Hear(string name, object? data)
    {
        switch (name)
        {
            case $"{Request}.Start" when Activity.Current is { } activity:
                Start(activity, Peek.At<HttpRequestMessage>(data, "Request"));
                break;
            case "System.Net.Http.Exception":
                StepOf(Activity.Current)?.End(Peek.At<Exception>(data, "Exception"));
                break;
            case $"{Request}.Stop":
                End(StepOf(Activity.Current), Peek.At<HttpResponseMessage>(data, "Response"));
                break;
        }
    }

    private static Step? StepOf(Activity? activity) => activity?.GetCustomProperty(Key) as Step;

    private static void Start(Activity activity, HttpRequestMessage? request)
    {
        if (request?.RequestUri is not { IsAbsoluteUri: true } uri || Place.Step.Entry is not { } entry)
        {
            return;
        }
        var isKnown = activity.TraceId == entry.TraceId;
        var step = Step.Start(Describe(request.Method.Method, uri), Place.Current, isKnown ? activity.SpanId : null);
        activity.SetCustomProperty(Key, step);
        if (!isKnown && activity.Parent == null && step != Step.None && !OtherTelemetry.HasDecided(activity))
        {
            Connect(request, step);
        }
    }

    /// <summary>
    /// In a job .NET knows no trace to go on with, so it would start another one. It leaves a header alone that is already
    /// there, and so does this when the app wrote it. An OpenTelemetry of the app sends the trace that it knows.
    /// </summary>
    private static void Connect(HttpRequestMessage request, Step step)
    {
        var isFree = !request.Headers.Contains(Propagation.Trace) || request.Options.TryGetValue(IsOurs, out _);
        if (isFree && DistributedContextPropagator.Current.Fields.Contains(Propagation.Trace))
        {
            request.Headers.Remove(Propagation.Trace);
            request.Headers.TryAddWithoutValidation(Propagation.Trace, Propagation.HeaderOf(step));
            request.Options.Set(IsOurs, true);
        }
    }

    private static StepOptions Describe(string method, Uri uri)
    {
        var address = Address.Of(uri);
        return new StepOptions(
            $"{method} {address.Target}",
            Layer.External,
            "HttpClient",
            [
                new(Names.Method, method),
                new(Names.Url, address.Url),
                new(Names.Server, uri.Host),
                new(Names.Port, uri.Port),
            ]
        );
    }

    private static void End(Step? step, HttpResponseMessage? response)
    {
        if (step == null)
        {
            return;
        }
        if (response == null)
        {
            // Without an exception before, the app stopped waiting, on purpose or because it took too long
            step.End(Failure.GivenUp());
            return;
        }
        var status = (int)response.StatusCode;
        step.Describe(Names.Status, status);
        step.End(status < 400 ? null : Failure.Answered(status));
    }
}
