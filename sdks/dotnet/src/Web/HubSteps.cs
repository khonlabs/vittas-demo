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

    public ValueTask<object?> InvokeMethodAsync(
        HubInvocationContext invocationContext,
        Func<HubInvocationContext, ValueTask<object?>> next
    ) => Run(invocationContext.Hub, invocationContext.HubMethodName, () => next(invocationContext));

    public Task OnConnectedAsync(HubLifetimeContext context, Func<HubLifetimeContext, Task> next) =>
        Run(context.Hub, nameof(Hub.OnConnectedAsync), () => next(context));

    public Task OnDisconnectedAsync(
        HubLifetimeContext context,
        Exception? exception,
        Func<HubLifetimeContext, Exception?, Task> next
    ) => Run(context.Hub, nameof(Hub.OnDisconnectedAsync), () => next(context, exception));

    private static T Run<T>(Hub hub, string method, Func<T> work) =>
        // Most hubs do nothing when someone comes or goes
        hub.GetType().GetMethod(method)?.DeclaringType == typeof(Hub)
            ? work()
            : Job.Run(Sdk.Running, Native, $"{WebNames.NameOf(hub.GetType())}.{method}", _ => null, work);
}
