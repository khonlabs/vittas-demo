using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using KhonLabs;
using KhonLabs.VittasSdk.Send;
using Microsoft.AspNetCore.Http.Features;
using Tests.Harness;

namespace Tests;

/// <summary>What happens to data on its way, whatever Vittas and the network do.</summary>
public sealed class SendingTests : IAsyncLifetime
{
    private FakeVittas vittas = null!;

    public async ValueTask InitializeAsync() => vittas = await FakeVittas.Start();

    public ValueTask DisposeAsync() => vittas.DisposeAsync();

    /// <summary>A line of the log that says which one it is.</summary>
    private sealed class Line(int number, int weight = 200, bool isBroken = false) : IItem
    {
        public string Scope => "Test";
        public int Weight => weight;

        public void Write(Protobuf output)
        {
            output.Fixed(1, 1);
            output.Message(5, () => Otlp.Value(output, $"{number} {new string('ก', weight - 200)}"));
            if (isBroken)
            {
                throw new InvalidOperationException("cannot be written");
            }
        }
    }

    private static Pipeline Start(string address)
    {
        var settings = new Settings(new VittasOptions { Endpoint = address, ApiKey = FakeVittas.Key, Metrics = false }, _ => null);
        var pipeline = new Pipeline(settings, [], () => [], () => { });
        pipeline.Start();
        return pipeline;
    }

    private int[] Arrived => [.. vittas.Lines.Select(line => int.Parse(line.Line.Body.StringValue.Split(' ')[0]))];

    private static async Task Wait(Func<bool> isTrue, int seconds = 20)
    {
        var since = Stopwatch.StartNew();
        while (!isTrue())
        {
            Assert.True(since.Elapsed < TimeSpan.FromSeconds(seconds), "it never happened");
            await Task.Delay(20);
        }
    }

    private static async Task Add(Pipeline pipeline, int from, int count)
    {
        foreach (var number in Enumerable.Range(from, count))
        {
            pipeline.Add(Signal.Logs, new Line(number));
            if (number % 50 == 0)
            {
                await Task.Delay(1);
            }
        }
    }

    [Theory]
    [InlineData(503)]
    [InlineData(429)]
    [InlineData(502)]
    [InlineData(404)]
    public async Task What_a_busy_Vittas_refuses_arrives_later_once_and_in_order(int status)
    {
        var isBusy = true;
        vittas.Answer = _ => isBusy ? status : 200;
        var pipeline = Start(vittas.Address);
        await Add(pipeline, 0, 3_000);
        await Wait(() => vittas.Requests.Count >= 2);
        isBusy = false;
        await Add(pipeline, 3_000, 1_000);

        await Wait(() => Arrived.Length >= 4_000);
        Assert.Equal(Enumerable.Range(0, 4_000), Arrived);
    }

    [Fact]
    public async Task What_was_measured_while_Vittas_was_away_arrives_when_it_is_back()
    {
        var port = new Uri(vittas.Address).Port;
        await vittas.DisposeAsync();
        var pipeline = Start($"http://127.0.0.1:{port}");
        await Add(pipeline, 0, 2_000);
        Assert.False(pipeline.Flush());
        await Task.Delay(1_500);
        vittas = await FakeVittas.Start(port);

        await Wait(() => Arrived.Length >= 2_000);
        Assert.Equal(Enumerable.Range(0, 2_000), Arrived);
    }

    [Fact]
    public async Task A_batch_whose_answer_got_lost_is_sent_again_with_the_same_bytes()
    {
        var count = 0;
        vittas.Answer = context =>
        {
            if (Interlocked.Increment(ref count) == 1)
            {
                context.Abort();
            }
            return 200;
        };
        var pipeline = Start(vittas.Address);
        pipeline.Add(Signal.Logs, new Line(1));

        await Wait(() => vittas.Requests.Count == 2);
        Assert.Equal(vittas.Requests.First().Body, vittas.Requests.Last().Body);
        await Task.Delay(300);
        Assert.Equal(2, vittas.Requests.Count);
    }

    [Theory]
    [InlineData(400)]
    [InlineData(401)]
    [InlineData(413)]
    [InlineData(500)]
    [InlineData(307)]
    public async Task What_can_never_work_is_not_tried_again_and_does_not_block_the_rest(int status)
    {
        var count = 0;
        vittas.Answer = _ => Interlocked.Increment(ref count) == 1 ? status : 200;
        var pipeline = Start(vittas.Address);
        pipeline.Add(Signal.Logs, new Line(1));
        await Wait(() => vittas.Requests.Count == 1);
        pipeline.Add(Signal.Logs, new Line(2));

        await Wait(() => Arrived.Length == 1);
        Assert.Equal([2], Arrived);
        Assert.Equal(2, vittas.Requests.Count);
    }

    [Fact]
    public async Task One_kind_of_data_that_is_refused_does_not_hold_up_the_others()
    {
        vittas.Answer = context => context.Request.Path == "/v1/traces" ? 503 : 200;
        var pipeline = Start(vittas.Address);
        pipeline.Add(Signal.Traces, new Line(1));
        await Wait(() => vittas.Requests.Any(request => request.Path == "/v1/traces"));
        pipeline.Add(Signal.Logs, new Line(2));

        await Wait(() => Arrived.Length == 1);
    }

    [Fact]
    public async Task An_item_that_cannot_be_written_costs_only_itself()
    {
        var pipeline = Start(vittas.Address);
        pipeline.Add(Signal.Logs, new Line(1));
        pipeline.Add(Signal.Logs, new Line(2, isBroken: true));
        pipeline.Add(Signal.Logs, new Line(3));

        Assert.True(await Task.Run(pipeline.Flush));
        Assert.Equal([1, 3], Arrived);
    }

    [Fact]
    public async Task Long_lines_go_in_several_bodies_of_at_most_4_MB_and_all_arrive()
    {
        var pipeline = Start(vittas.Address);
        foreach (var number in Enumerable.Range(0, 400))
        {
            pipeline.Add(Signal.Logs, new Line(number, 60_000));
        }

        await Wait(() => Arrived.Length == 400);
        Assert.Equal(Enumerable.Range(0, 400), Arrived);
        foreach (var (_, body, _) in vittas.Requests)
        {
            using var plain = new System.IO.Compression.GZipStream(new MemoryStream(body), System.IO.Compression.CompressionMode.Decompress);
            var all = new MemoryStream();
            plain.CopyTo(all);
            Assert.InRange(all.Length, 1, 4 * 1024 * 1024);
        }
    }

    [Fact]
    public async Task An_app_that_measures_more_than_it_can_send_keeps_the_oldest_and_little_memory()
    {
        vittas.Answer = _ => 503;
        var pipeline = Start(vittas.Address);
        var before = GC.GetTotalMemory(true);
        var random = new Random(1);
        foreach (var number in Enumerable.Range(0, 1_000_000))
        {
            pipeline.Add(Signal.Logs, new Line(number));
        }
        Assert.InRange(GC.GetTotalMemory(true) - before, 0, 40 * 1024 * 1024);

        vittas.Answer = _ => 200;
        await Wait(() => Arrived.Length >= 8_192);
        var arrived = Arrived;
        Assert.Equal(arrived.Order().Distinct(), arrived);
        Assert.Equal(Enumerable.Range(0, 2_000), arrived[..2_000]);
    }

    [Fact]
    public void The_end_of_a_long_outage_says_how_much_was_lost()
    {
        var told = new List<string>();
        var connection = new Connection("http://vittas", told.Add);
        for (var time = 0; time < 3; time++)
        {
            connection.Answered(Signal.Traces, 0);
            connection.HasDropped(0);
        }
        connection.HasDropped(1_200);
        connection.HasDropped(34);
        connection.Answered(Signal.Traces, 200);

        Assert.Equal(
            [
                "More data is waiting for http://vittas than the app should keep in memory, so new data is dropped for now",
                "Sending data works again, and 1,234 steps, lines or numbers are lost",
            ],
            told[1..]
        );
    }

    [Fact]
    public void What_people_are_told_is_short_and_comes_once()
    {
        var told = new List<string>();
        var connection = new Connection("http://vittas", told.Add);

        // A restart takes a moment, and nobody has to know
        Assert.True(connection.Answered(Signal.Traces, 503));
        Assert.True(connection.Answered(Signal.Traces, 0));
        Assert.False(connection.Answered(Signal.Traces, 200));
        Assert.Empty(told);

        foreach (var signal in new[] { Signal.Traces, Signal.Logs, Signal.Traces, Signal.Logs, Signal.Traces, Signal.Logs, Signal.Traces })
        {
            Assert.True(connection.Answered(signal, 0));
        }
        Assert.Contains("Cannot send data to http://vittas", Assert.Single(told));
        connection.Answered(Signal.Logs, 200);
        Assert.Equal("Sending data works again", told[1]);

        Assert.False(connection.Answered(Signal.Logs, 401));
        Assert.False(connection.Answered(Signal.Traces, 401));
        Assert.Contains("The API key is wrong", Assert.Single(told[2..]));
        connection.Answered(Signal.Metrics, 200);
        Assert.Equal(4, told.Count);

        // Each of them is about one batch, and the next one can be fine
        foreach (var signal in new[] { Signal.Logs, Signal.Traces, Signal.Logs })
        {
            Assert.False(connection.Answered(signal, 413));
            Assert.False(connection.IsAway(signal));
            connection.Answered(signal, 200);
        }
        Assert.Equal(["http://vittas answered HTTP 413 instead of accepting logs"], told[4..]);
        Assert.False(connection.Answered(Signal.Traces, 500));
        Assert.Equal("http://vittas answered HTTP 500 instead of accepting traces", told[5]);

        foreach (var signal in new[] { Signal.Logs, Signal.Traces, Signal.Logs, Signal.Traces, Signal.Logs, Signal.Traces })
        {
            Assert.True(connection.Answered(signal, 404));
        }
        connection.Answered(Signal.Traces, 200);
        connection.Answered(Signal.Logs, 200);
        Assert.Equal(["http://vittas answered HTTP 404 instead of accepting logs", "Sending data works again"], told[6..]);
    }
}
