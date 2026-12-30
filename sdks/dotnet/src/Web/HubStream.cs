using System.Diagnostics.CodeAnalysis;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Threading.Channels;
using KhonLabs.VittasSdk.Core;

namespace KhonLabs.VittasSdk.Web;

/// <summary>Follows the streams of one type that methods of a hub give.</summary>
internal abstract class HubStream
{
    private static readonly ConditionalWeakTable<Type, HubStream?> Known = [];

    /// <summary>Nothing for a method that gives no stream.</summary>
    public static HubStream? Of(Type result) => Known.GetValue(result, Find);

    /// <summary>Gives what SignalR should read instead, which is the same stream for whoever reads it.</summary>
    public abstract object? Follow(object? stream, Step step, Action<Exception?> over, CancellationToken aborted);

    [UnconditionalSuppressMessage("Trimming", "IL2070", Justification = "SignalR keeps what its methods return")]
    [UnconditionalSuppressMessage("AOT", "IL3050", Justification = "Not without dynamic code")]
    private static HubStream? Find(Type type)
    {
        // An app that is compiled ahead of time has no code for this, so the job is over when the method returns
        if (!RuntimeFeature.IsDynamicCodeSupported)
        {
            return null;
        }
        if (type.IsGenericType && type.GetGenericTypeDefinition() is var task && (task == typeof(Task<>) || task == typeof(ValueTask<>)))
        {
            type = type.GetGenericArguments()[0];
        }
        for (var each = type; each != null; each = each.BaseType)
        {
            if (each.IsGenericType && each.GetGenericTypeDefinition() == typeof(ChannelReader<>))
            {
                return Make(typeof(Channel<>), each);
            }
        }
        var items = type.GetInterfaces()
            .Append(type)
            .FirstOrDefault(each => each.IsGenericType && each.GetGenericTypeDefinition() == typeof(IAsyncEnumerable<>));
        return items == null ? null : Make(typeof(Items<>), items);
    }

    [RequiresDynamicCode("Needs code for the type of the items")]
    [UnconditionalSuppressMessage("Trimming", "IL2055", Justification = "The classes below ask nothing of their types")]
    [UnconditionalSuppressMessage("Trimming", "IL2071", Justification = "The classes below ask nothing of their types")]
    private static HubStream Make([DynamicallyAccessedMembers(DynamicallyAccessedMemberTypes.PublicParameterlessConstructor)] Type kind, Type stream) =>
        (HubStream)Activator.CreateInstance(kind.MakeGenericType(stream.GetGenericArguments()))!;

    /// <summary>The app writes into it, and it says itself when that is over and everything was read.</summary>
    private sealed class Channel<T> : HubStream
    {
        public override object? Follow(object? stream, Step step, Action<Exception?> over, CancellationToken aborted)
        {
            if (stream is ChannelReader<T> channel)
            {
                // Nobody reads the rest for a caller who is gone, so it would never be over
                var gone = aborted.UnsafeRegister(_ => over(null), null);
                _ = Work.Follow(
                    channel.Completion,
                    thrown =>
                    {
                        gone.Unregister();
                        over(thrown);
                    }
                );
            }
            else
            {
                over(null);
            }
            return stream;
        }
    }

    private sealed class Items<T> : HubStream
    {
        public override object? Follow(object? stream, Step step, Action<Exception?> over, CancellationToken aborted)
        {
            if (stream is IAsyncEnumerable<T> items)
            {
                return new Followed<T>(items, step, over);
            }
            over(null);
            return stream;
        }
    }

    private sealed class Followed<T>(IAsyncEnumerable<T> items, Step step, Action<Exception?> over) : IAsyncEnumerable<T>
    {
        public IAsyncEnumerator<T> GetAsyncEnumerator(CancellationToken cancellationToken = default) =>
            new Reading<T>(
                items.GetAsyncEnumerator(cancellationToken),
                step,
                // The caller can stop when it has read enough
                thrown => over(cancellationToken.IsCancellationRequested && thrown is OperationCanceledException ? null : thrown)
            );
    }

    private sealed class Reading<T>(IAsyncEnumerator<T> items, Step step, Action<Exception?> over) : IAsyncEnumerator<T>
    {
        public T Current => items.Current;

        public ValueTask<bool> MoveNextAsync() =>
            Work.Run(
                step,
                items.MoveNextAsync,
                thrown =>
                {
                    if (thrown != null)
                    {
                        over(thrown);
                    }
                }
            );

        public ValueTask DisposeAsync() => Work.Run(step, items.DisposeAsync, over);
    }
}
