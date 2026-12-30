using KhonLabs.VittasSdk.Core;
using KhonLabs.VittasSdk.Web;

namespace KhonLabs.VittasSdk.GraphQL;

/// <summary>
/// Measures what a DataLoader does for many fields at once. Its queries belong to none of the resolvers that wait for it.
/// </summary>
internal static class BatchSteps
{
    public static IDisposable Start(object loader) =>
        Safely.Get(
            () => Scope.Start(Step.Start(WebNames.Describe(loader.GetType(), Layer.Provider, "DataLoader")), scope => scope.Step.End(scope.Failure)),
            Scope.None
        );

    public static void Fail(object error) =>
        Safely.Run(() =>
        {
            if (Place.Current is Scope scope && error is Exception thrown)
            {
                scope.Failure ??= Failure.Of(thrown);
            }
        });
}
