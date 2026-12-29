using Xunit.Sdk;
using Xunit.v3;

[assembly: TestCollectionOrderer(typeof(Tests.Harness.Order))]

namespace Tests.Harness;

/// <summary>
/// OpenTelemetry stays in the process once a test has used it, and the SDK does less for MassTransit when it is there. So
/// the tests with it come last.
/// </summary>
public sealed class Order : ITestCollectionOrderer
{
    public IReadOnlyCollection<T> OrderTestCollections<T>(IReadOnlyCollection<T> testCollections)
        where T : ITestCollection =>
        [.. testCollections.OrderBy(tests => tests.TestCollectionDisplayName.Contains(nameof(OpenTelemetryTests), StringComparison.Ordinal))];
}
