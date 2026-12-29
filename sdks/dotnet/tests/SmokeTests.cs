using Vittas.Tests.Harness;

namespace Vittas.Tests;

public sealed class SmokeTests
{
    [Fact]
    public async Task Prints()
    {
        await using var app = await Measured.Run(app =>
        {
            app.Use(async (context, next) => { await Task.Delay(3); await next(context); await Task.Delay(3); });
            app.MapGet("/orders/{id}", (int id) => new { id });
            app.MapGet("/boom", string () => throw new InvalidOperationException("it broke"));
        });
        foreach (var path in new[] { "/orders/7", "/boom", "/nothing" })
        {
            var (answer, seen) = await app.Get(path);
            TestContext.Current.TestOutputHelper!.WriteLine($"{path} {answer.StatusCode}");
            foreach (var span in seen.Spans) TestContext.Current.TestOutputHelper!.WriteLine(span.ToString());
        }
    }
}
