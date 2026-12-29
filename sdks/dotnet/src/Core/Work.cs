using System.Collections.Concurrent;
using System.Diagnostics;
using System.Reflection;

namespace KhonLabs.VittasSdk.Core;

/// <summary>Measures work of the app, whether it is over when it returns or gives a task for the rest.</summary>
/// <remarks>
/// The app gets a task with the same result, the same exceptions and the same way to be cancelled. The SDK never throws
/// an exception of the app again, which would add a line to its stack.
/// </remarks>
internal static class Work
{
    /// <summary>Runs work that belongs to a place, and says when it is over and why it failed.</summary>
    /// <remarks>
    /// Not an <c>async</c> method. That would hide from the caller what the work changes in an <c>AsyncLocal</c> before
    /// it waits for the first time.
    /// </remarks>
    [StackTraceHidden]
    public static T Run<T>(IPlace place, Func<T> work, Action<Exception?> over)
    {
        var before = Place.Current;
        Place.Current = place;
        T result;
        try
        {
            result = work();
        }
        catch (Exception thrown)
        {
            Place.Current = before;
            Tell(over, thrown);
            throw;
        }
        Place.Current = before;
        return Results<T>.Follow(result, over);
    }

    public static Task Follow(Task task, Action<Exception?> over)
    {
        if (task.IsCompletedSuccessfully)
        {
            Tell(over, null);
            return task;
        }
        return Wait(task, over).Unwrap();

        static async Task<Task> Wait(Task task, Action<Exception?> over)
        {
            await task.ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
            Tell(over, ExceptionOf(task));
            return task;
        }
    }

    public static Task<T> Follow<T>(Task<T> task, Action<Exception?> over)
    {
        if (task.IsCompletedSuccessfully)
        {
            Tell(over, null);
            return task;
        }
        return Wait(task, over).Unwrap();

        static async Task<Task<T>> Wait(Task<T> task, Action<Exception?> over)
        {
            await ((Task)task).ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
            Tell(over, ExceptionOf(task));
            return task;
        }
    }

    private static ValueTask Follow(ValueTask task, Action<Exception?> over)
    {
        // Asking it for its task is a use, and it allows only one
        return new ValueTask(Follow(task.AsTask(), over));
    }

    private static ValueTask<T> Follow<T>(ValueTask<T> task, Action<Exception?> over)
    {
        return new ValueTask<T>(Follow(task.AsTask(), over));
    }

    /// <summary>The same for a result whose type is only known when the app runs.</summary>
    public static object? Follow(object? result, Type type, Action<Exception?> over) =>
        ByType
            .GetOrAdd(
                type,
                given =>
                    typeof(Work)
                        .GetMethod(nameof(FollowBoxed), BindingFlags.Static | BindingFlags.NonPublic)!
                        .MakeGenericMethod(given == typeof(void) ? typeof(object) : given)
                        .CreateDelegate<Func<object?, Action<Exception?>, object?>>()
            )
            .Invoke(result, over);

    private static readonly ConcurrentDictionary<Type, Func<object?, Action<Exception?>, object?>> ByType = [];

    private static object? FollowBoxed<T>(object? result, Action<Exception?> over) =>
        result is T known ? Results<T>.Follow(known, over) : Results<object?>.Follow(result, over);

    private static void Tell(Action<Exception?> over, Exception? thrown)
    {
        try
        {
            over(thrown);
        }
        catch (Exception mistake)
        {
            Safely.Report(mistake);
        }
    }

    /// <summary>What an <c>await</c> would throw.</summary>
    private static Exception? ExceptionOf(Task task)
    {
        if (!task.IsCanceled)
        {
            return task.Exception is { } all ? all.InnerException ?? all : null;
        }
        // A task only gives the exception that cancelled it to those who wait
        try
        {
            task.GetAwaiter().GetResult();
            return null;
        }
        catch (Exception cancelled)
        {
            return cancelled;
        }
    }

    /// <summary>Knows how to wait for a type of result, which is only looked up once for each.</summary>
    private static class Results<T>
    {
        private static readonly Func<T, Action<Exception?>, T>? Later = Find();

        public static T Follow(T result, Action<Exception?> over)
        {
            if (Later != null && result != null)
            {
                return Later(result, over);
            }
            Tell(over, null);
            return result;
        }

        private static Func<T, Action<Exception?>, T>? Find()
        {
            var type = typeof(T);
            if (type == typeof(Task) || type == typeof(ValueTask))
            {
                return Method(type, 0).CreateDelegate<Func<T, Action<Exception?>, T>>();
            }
            var kind = type.IsGenericType ? type.GetGenericTypeDefinition() : null;
            return kind == typeof(Task<>) || kind == typeof(ValueTask<>)
                ? Method(kind, 1)
                    .MakeGenericMethod(type.GetGenericArguments())
                    .CreateDelegate<Func<T, Action<Exception?>, T>>()
                : null;
        }

        private static MethodInfo Method(Type kind, int arguments) =>
            typeof(Work)
                .GetMethods(BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic)
                .Single(method =>
                    method.Name == nameof(Follow)
                    && method.GetParameters().Length == 2
                    && method.GetGenericArguments().Length == arguments
                    && method.GetParameters()[0].ParameterType is var first
                    && (first == kind || first.IsGenericType && first.GetGenericTypeDefinition() == kind)
                );
    }
}
