using System.Diagnostics;
using System.Text;

namespace Tests.Harness;

/// <summary>An app that runs in a process of its own, as it does for a user.</summary>
public sealed class StartedApp : IAsyncDisposable
{
    private readonly Process process;
    private readonly StringBuilder told = new();
    private readonly TaskCompletionSource<string> address = new(TaskCreationOptions.RunContinuationsAsynchronously);

    /// <summary>Its own folder, with the files that the test wants the app to find.</summary>
    private readonly string folder = Directory.CreateTempSubdirectory("vittas-app-").FullName;

    private StartedApp(string program, string[] arguments, IEnumerable<(string, string)> variables, IEnumerable<(string, string)> files)
    {
        foreach (var (name, text) in files)
        {
            File.WriteAllText(Path.Combine(folder, name), text);
        }
        var start = new ProcessStartInfo(program, arguments)
        {
            WorkingDirectory = folder,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            Environment = { ["ASPNETCORE_URLS"] = "http://127.0.0.1:0", ["Logging__Console__FormatterName"] = "simple" },
        };
        foreach (var (name, value) in variables)
        {
            start.Environment[name] = value;
        }
        process = Process.Start(start)!;
        process.OutputDataReceived += (_, line) => Hear(line.Data);
        process.ErrorDataReceived += (_, line) => Hear(line.Data);
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
    }

    private void Hear(string? line)
    {
        lock (told)
        {
            told.AppendLine(line);
        }
        if (line?.Split("Now listening on: ") is [_, var found])
        {
            address.TrySetResult(found);
        }
    }

    public static StartedApp Start(string kind, IEnumerable<(string, string)> variables, params (string, string)[] files)
    {
        var output = AppContext.BaseDirectory.TrimEnd('/');
        var started = Path.Combine(output, "..", "..", "..", "Started", "bin", "Debug", Path.GetFileName(output), "Started.dll");
        return new("dotnet", [started, kind], variables, files);
    }

    public static StartedApp Run(string program, IEnumerable<(string, string)> variables) => new(program, [], variables, []);

    public static (string, string)[] Variables(FakeVittas vittas) =>
        [("OTEL_EXPORTER_OTLP_ENDPOINT", vittas.Address), ("OTEL_EXPORTER_OTLP_HEADERS", $"x-vittas-key={FakeVittas.Key}")];

    public string Told
    {
        get
        {
            lock (told)
            {
                return told.ToString();
            }
        }
    }

    public IEnumerable<string> Warnings => Told.Split('\n').Where(line => line.StartsWith("[vittas]", StringComparison.Ordinal)).Select(line => line.Trim());

    public long Memory
    {
        get
        {
            process.Refresh();
            return process.WorkingSet64;
        }
    }

    public TimeSpan ProcessorTime
    {
        get
        {
            process.Refresh();
            return process.TotalProcessorTime;
        }
    }

    public async Task<HttpClient> Client() => new() { BaseAddress = new Uri(await address.Task.WaitAsync(TimeSpan.FromSeconds(20))), Timeout = TimeSpan.FromSeconds(20) };

    /// <summary>Asks it to stop, as Docker does, and says how long that took.</summary>
    public async Task<TimeSpan> Stop()
    {
        var since = Stopwatch.StartNew();
        using var kill = Process.Start("kill", ["-TERM", $"{process.Id}"]);
        await Exit();
        return since.Elapsed;
    }

    public async Task<int> Exit()
    {
        await process.WaitForExitAsync(new CancellationTokenSource(TimeSpan.FromSeconds(20)).Token);
        return process.ExitCode;
    }

    public async ValueTask DisposeAsync()
    {
        if (!process.HasExited)
        {
            process.Kill();
            await process.WaitForExitAsync();
        }
        process.Dispose();
        Directory.Delete(folder, true);
    }
}
