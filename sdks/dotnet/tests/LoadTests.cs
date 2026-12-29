using System.Diagnostics;
using Tests.Harness;

namespace Tests;

/// <summary>An app that has as much to do as it can.</summary>
public sealed class LoadTests(ITestOutputHelper output)
{
    private static readonly TimeSpan Time = TimeSpan.FromSeconds(8);

    [Theory]
    [InlineData(64)]
    public async Task An_app_at_full_speed_loses_nothing(int clients)
    {
        await using var vittas = await FakeVittas.Start();
        await using var app = StartedApp.Start("web", [.. StartedApp.Variables(vittas), ("Logging__LogLevel__Default", "Warning"), ("Logging__LogLevel__Microsoft.Hosting.Lifetime", "Information")]);
        using var client = await app.Client();
        await client.GetStringAsync("/work?ms=1");
        var since = Stopwatch.StartNew();
        var counts = await Task.WhenAll(
            Enumerable.Range(0, clients).Select(_ => Task.Run(async () =>
            {
                var count = 0;
                while (since.Elapsed < Time)
                {
                    await client.GetStringAsync("/work?ms=1");
                    count++;
                }
                return count;
            }))
        );
        var rate = counts.Sum() / since.Elapsed.TotalSeconds;
        var memory = app.Memory >> 20;
        var time = app.ProcessorTime;
        await app.Stop();

        output.WriteLine($"{rate:0} requests a second, {memory} MB, {time}");
        Assert.True(rate > 1_000, $"only {rate:0} requests a second, so this says nothing");
        Assert.Equal(counts.Sum() + 1, vittas.Spans.Count(span => span.Layer() == "request"));
        Assert.Equal(counts.Sum() + 1, vittas.Spans.Count(span => span.Name == "look"));
        Assert.Empty(app.Warnings);
    }
}
