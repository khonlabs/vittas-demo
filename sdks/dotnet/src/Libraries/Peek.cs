using System.Collections.Concurrent;
using System.Diagnostics.CodeAnalysis;
using System.Reflection;

namespace KhonLabs.VittasSdk.Libraries;

/// <summary>
/// Reads what a library tells about itself. Its classes cannot be named here, because an app may have another version of it
/// or none.
/// </summary>
internal static class Peek
{
    private static readonly ConcurrentDictionary<(Type, string), Func<object, object?>?> Known = [];

    /// <summary>Gives nothing when there is no such property.</summary>
    public static T? At<T>(object? target, string name)
        where T : class
    {
        if (target == null)
        {
            return null;
        }
        var read = Known.GetOrAdd((target.GetType(), name), key => ReaderOf(key.Item1, key.Item2));
        return read?.Invoke(target) as T;
    }

    [UnconditionalSuppressMessage(
        "Trimming",
        "IL2070",
        Justification = "Libraries keep what they tell to a DiagnosticListener. Without it, the step is missing"
    )]
    private static Func<object, object?>? ReaderOf(Type type, string name)
    {
        // A class that the library keeps to itself can have it only as a part of an interface
        var property = type.GetProperty(name, BindingFlags.Instance | BindingFlags.Public)
            ?? type.GetInterfaces().Select(each => each.GetProperty(name)).FirstOrDefault(found => found != null);
        return property == null ? null : property.GetValue;
    }
}
