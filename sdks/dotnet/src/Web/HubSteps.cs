using System.Diagnostics.CodeAnalysis;
using System.Runtime.CompilerServices;
using KhonLabs.VittasSdk.Core;
using KhonLabs.VittasSdk.Send;
using Microsoft.AspNetCore.SignalR;

namespace KhonLabs.VittasSdk.Web;

/// <summary>
/// Measures each message of a hub of SignalR. The connection stays open for hours, so each one is a job of its own.
/// </summary>
internal sealed class HubSteps : IHubFilter
{
    private const string Native = "SignalR hub method";

    /// <summary>The page of Blazor says this after each change that it has shown.</summary>
    private const string Shown = "OnRenderCompleted";

    public ValueTask<object?> InvokeMethodAsync(
        HubInvocationContext invocationContext,
        Func<HubInvocationContext, ValueTask<object?>> next
    )
    {
        var method = invocationContext.HubMethodName;
        var step = method == Shown && WebNames.IsFramework(invocationContext.Hub.GetType())
            ? Step.None
            : Start(invocationContext.Hub, method);
        if (step == Step.None)
        {
            return next(invocationContext);
        }
        var aborted = invocationContext.Context.ConnectionAborted;
        var streams = Safely.Get(() => HubStream.Of(invocationContext.HubMethod.ReturnType), null);
        return streams == null
            ? Work.Run(step, () => next(invocationContext), thrown => Finish(step, thrown, aborted))
            : Follow(streams, step, () => next(invocationContext), aborted);
    }

    /// <summary>A method that gives a stream works while SignalR reads that, which is after it has returned.</summary>
    private static async ValueTask<object?> Follow(
        HubStream streams,
        Step step,
        Func<ValueTask<object?>> work,
        CancellationToken aborted
    )
    {
        var result = await Work.Run(
                step,
                work,
                thrown =>
                {
                    if (thrown != null)
                    {
                        Finish(step, thrown, aborted);
                    }
                }
            )
            .ConfigureAwait(false);
        return Safely.Get(() => streams.Follow(result, step, thrown => Finish(step, thrown, aborted), aborted), result);
    }

    public Task OnConnectedAsync(HubLifetimeContext context, Func<HubLifetimeContext, Task> next) =>
        Run(context, nameof(Hub.OnConnectedAsync), () => next(context));

    public Task OnDisconnectedAsync(
        HubLifetimeContext context,
        Exception? exception,
        Func<HubLifetimeContext, Exception?, Task> next
    ) => Run(context, nameof(Hub.OnDisconnectedAsync), () => next(context, exception));

    private static Task Run(HubLifetimeContext context, string method, Func<Task> work)
    {
        // Most hubs do nothing when someone comes or goes
        var step = Safely.Get(() => IsWritten(context.Hub.GetType(), method), false) ? Start(context.Hub, method) : Step.None;
        var aborted = context.Context.ConnectionAborted;
        return step == Step.None ? work() : Work.Run(step, work, thrown => Finish(step, thrown, aborted));
    }

    /// <summary>A hub can also have another method with the same name.</summary>
    [UnconditionalSuppressMessage("Trimming", "IL2070", Justification = "MapHub keeps the public methods of a hub")]
    private static bool IsWritten(Type hub, string method) =>
        hub.GetMethods()
            .Any(each =>
                each.Name == method && each.DeclaringType != typeof(Hub) && each.GetBaseDefinition().DeclaringType == typeof(Hub)
            );

    private static Step Start(Hub hub, string method) =>
        Sdk.Running is not { } sink
            ? Step.None
            : Safely.Get(() => Job.Start(sink, Native, $"{WebNames.NameOf(hub.GetType())}.{method}", _ => null), Step.None);

    private static void Finish(Step step, Exception? thrown, CancellationToken aborted)
    {
        if (step.HasEnded)
        {
            return;
        }
        Safely.Run(() =>
            Job.Finish(
                step,
                thrown == null ? null : Failure.Of(thrown),
                aborted.IsCancellationRequested ? Outcome.Abandoned
                    // What the app wants to tell the caller, like an answer such as 400
                    : thrown is HubException { InnerException: null } ? Outcome.Rejected
                    : Outcome.Failed
            )
        );
    }
}
