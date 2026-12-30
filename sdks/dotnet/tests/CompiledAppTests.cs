using System.Diagnostics;
using System.Net;
using System.Text;
using Tests.Harness;

namespace Tests;

/// <summary>
/// An app that is compiled ahead of time and has no .NET with it. Whatever nobody names is missing in there, and a
/// warning about that stops the compiler.
/// </summary>
public sealed class CompiledAppTests
{
    private static async Task<string> Compile()
    {
        var output = AppContext.BaseDirectory.TrimEnd('/');
        var folder = Path.GetFullPath(Path.Combine(output, "..", "..", "..", "Compiled"));
        var program = Path.Combine(folder, "bin", "published", Path.GetFileName(output));
        using var compiler = Process.Start(new ProcessStartInfo(
            "dotnet",
            ["publish", folder, "--configuration", "Release", "--framework", Path.GetFileName(output), "--output", program]
        )
        {
            RedirectStandardOutput = true,
        })!;
        var told = await compiler.StandardOutput.ReadToEndAsync();
        await compiler.WaitForExitAsync();
        Assert.True(compiler.ExitCode == 0, told);
        return Path.Combine(program, "Compiled");
    }

    [Fact]
    public async Task An_app_that_is_compiled_ahead_of_time_works_as_before_and_sends_its_steps()
    {
        // The compiler of .NET needs one for C to put the program together
        var hasLinker = Environment.GetEnvironmentVariable("PATH")!.Split(':').Any(folder => File.Exists(Path.Combine(folder, "clang")));
        Assert.SkipUnless(hasLinker || Environment.GetEnvironmentVariable("CI") != null, "clang is not installed");
        var program = await Compile();
        await using var vittas = await FakeVittas.Start();
        await using var app = StartedApp.Run(program, StartedApp.Variables(vittas));
        using var client = await app.Client();

        Assert.Equal("""{"id":4,"total":12.0}""", await client.GetStringAsync("/order/4"));
        using var order = new StringContent("""{"id":"x"}""", Encoding.UTF8, "application/json");
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsync("/order", order)).StatusCode);
        Assert.Equal(HttpStatusCode.InternalServerError, (await client.GetAsync("/broken")).StatusCode);
        await app.Stop();
        Assert.Equal(0, await app.Exit());

        var seen = SeenOf("GET /order/{id:int}");
        Assert.Equal("GET /order/{id:int} > route handler > count", seen.PathTo("count"));
        Assert.Equal("GET /order/{id:int} > route handler > price", seen.PathTo("price"));
        Assert.Contains(vittas.Spans, span => span.Name == "tell the store");
        // It says what it leaves out, and the work is done anyway
        Assert.False(seen.Has("measure"));
        Assert.Contains("ValueTask of Size", app.Told, StringComparison.Ordinal);
        Assert.Contains("The methods of IPrices will be no steps", app.Told, StringComparison.Ordinal);
        Assert.Contains("order", SeenOf("POST /order")["route handler"].Get("fw.invalid") as string, StringComparison.Ordinal);
        var broken = SeenOf("GET /broken")["route handler"];
        Assert.Equal("the store is closed", broken.Status.Message);

        Seen SeenOf(string name) =>
            new(vittas.SpansOf(vittas.Spans.Single(span => span.Name == name).TraceId.Hex()));
    }
}
