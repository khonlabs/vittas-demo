using Microsoft.AspNetCore.Builder;
using Serilog;
using Serilog.Core;
using Serilog.Events;
using Tests.Harness;

namespace Tests;

/// <summary>Serilog writes the log in place of ASP.NET Core, and passes nothing on unless it is told to.</summary>
public sealed class SerilogTests
{
    private static async Task<int> CountOf(string text, string last)
    {
        await Measured.Until(() => Measured.Vittas.Lines.FirstOrDefault(line => line.Line.Body.StringValue == last).Line);
        return Measured.Vittas.Lines.Count(line => line.Line.Body.StringValue == text);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Each_line_reaches_Vittas_once_and_Serilog_still_gets_it(bool passesOn)
    {
        var sink = new Sink();
        var id = Guid.NewGuid().ToString("N");
        await using (
            var app = await Measured.Run(
                builder => builder.Services.AddSerilog((_, log) => log.WriteTo.Sink(sink), preserveStaticLogger: true, writeToProviders: passesOn),
                app =>
                    app.MapGet("/log", (ILogger<SerilogTests> log) =>
                    {
                        using var scope = log.BeginScope(new Dictionary<string, object> { ["Tenant"] = "a" });
                        log.LogDebug("detail {Id}", id);
                        log.LogWarning("order {Id}", id);
                        log.LogWarning("last {Id}", id);
                        return "ok";
                    })
            )
        )
        {
            var (_, seen) = await app.Get("/log");

            Assert.Equal(1, await CountOf($"order {id}", $"last {id}"));
            Assert.Equal(0, await CountOf($"detail {id}", $"last {id}"));
            var line = Measured.Vittas.Lines.Single(line => line.Line.Body.StringValue == $"order {id}").Line;
            Assert.Equal(seen["route handler"].SpanId, line.SpanId);
            Assert.Equal(id, Spans.ValueOf(line.Attributes, "Id"));
        }
        var written = Assert.Single(sink.Events, each => each.MessageTemplate.Text == "order {Id}");
        Assert.True(written.Properties.ContainsKey("Tenant"));
        Assert.True(sink.IsDisposed);
    }

    [Fact]
    public async Task An_argument_that_was_not_accepted_is_still_named()
    {
        await using var app = await Measured.Run(
            builder => builder.Services.AddSerilog((_, log) => log.WriteTo.Sink(new Sink()), preserveStaticLogger: true),
            app => app.MapGet("/orders/{id}", (int id) => id)
        );
        var (_, seen) = await app.Get("/orders/x");

        Assert.Contains(seen.Spans, step => step.Status?.Message == "Invalid input at id: Expected int");
    }

    private sealed class Sink : ILogEventSink, IDisposable
    {
        public System.Collections.Concurrent.ConcurrentQueue<LogEvent> Events { get; } = [];
        public bool IsDisposed { get; private set; }

        public void Emit(LogEvent logEvent) => Events.Enqueue(logEvent);

        public void Dispose() => IsDisposed = true;
    }
}
