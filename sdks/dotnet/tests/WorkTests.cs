using System.Diagnostics;
using KhonLabs.VittasSdk.Core;
using Tests.Harness;
using V = KhonLabs.Vittas;

namespace Tests;

/// <summary>What an app can add itself, and the promise that its own work goes on as it would without the SDK.</summary>
public sealed class WorkTests(WorkTests.Fixture fixture) : IClassFixture<WorkTests.Fixture>
{
    public sealed class Fixture : IAsyncLifetime
    {
        public App App { get; private set; } = null!;
        private readonly AsyncLocal<string> ambient = new();
        public static readonly TaskCompletionSource<string> Left = new();

        public async ValueTask InitializeAsync() =>
            App = await Measured.Run(app =>
            {
                app.MapGet("/trace", async () => await V.Trace("price order", async () => { await Task.Delay(2); return await V.Trace("add tax", () => Task.FromResult(7)); }));
                app.MapGet("/fails", async () => { await V.Trace("price order", async () => { await Task.Yield(); throw new InvalidOperationException("no price"); }); });
                app.MapGet("/caught", () =>
                {
                    try { V.Trace("risky", () => { throw new InvalidOperationException("fell back"); }); }
                    catch (InvalidOperationException error) { V.RecordError(error); }
                    return "ok";
                });
                app.MapGet("/ambient", () => V.Trace("sets it", () => { ambient.Value = "set"; return Task.CompletedTask; }).ContinueWith(_ => ambient.Value));
                app.MapGet("/background", () =>
                {
                    _ = Task.Run(async () => { await Task.Delay(300); Left.SetResult(V.Trace("left behind", () => "done")); });
                    return "ok";
                });
                app.MapGet("/unobserved", () => { _ = Task.Run(() => throw new InvalidOperationException("nobody waits")); return "ok"; });
            });

        public ValueTask DisposeAsync() => App.DisposeAsync();
    }

    [Fact]
    public async Task Work_that_the_app_names_is_a_step_with_what_runs_inside()
    {
        var (answer, seen) = await fixture.App.Get("/trace");

        Assert.Equal("7", await answer.Content.ReadAsStringAsync());
        Assert.Equal("GET /trace > route handler > price order > add tax", seen.PathTo("add tax"));
        Assert.Equal("provider", seen["price order"].Layer());
    }

    [Fact]
    public async Task The_deepest_step_has_the_exception_and_those_around_it_failed_too()
    {
        var (_, seen) = await fixture.App.Get("/fails");

        Assert.Equal("price order", seen.OnlyException.Step.Name);
        Assert.True(seen["route handler"].Failed());
        Assert.True(seen.Root.Failed());
    }

    [Fact]
    public async Task An_exception_that_the_app_caught_and_reported_makes_the_request_fail()
    {
        var (answer, seen) = await fixture.App.Get("/caught");

        Assert.True(answer.IsSuccessStatusCode);
        Assert.True(seen.Root.Failed());
        Assert.Equal("fell back", seen.Root.Status.Message);
        Assert.Equal(seen.Root, seen.OnlyException.Step);
        Assert.Equal("System.InvalidOperationException", seen["risky"].Get("error.type"));
    }

    [Fact]
    public async Task What_work_leaves_in_an_AsyncLocal_is_there_afterwards()
    {
        var (answer, _) = await fixture.App.Get("/ambient");

        Assert.Equal("set", await answer.Content.ReadAsStringAsync());
    }

    [Fact]
    public void A_loop_that_a_request_started_is_not_part_of_it_for_as_long_as_the_app_runs()
    {
        var entry = new Entry(new Nowhere(), ActivityTraceId.CreateRandom());
        var root = Step.StartEntry(new StepOptions("GET /", Layer.Request, ""), entry, ActivitySpanId.CreateRandom(), default);
        Place.Current = root;
        try
        {
            root.End();
            entry.End(Outcome.Succeeded);
            var import = Step.Start(new StepOptions("import", Layer.Provider, ""));
            Assert.NotEqual(Step.None, import);

            entry.EndedAt -= 6 * Stopwatch.Frequency;
            Assert.Equal(Step.None, Step.Start(new StepOptions("a later round", Layer.Provider, "")));
            Assert.False(Place.IsInside);

            // What began in time goes on, and so does all that it calls
            Place.Current = import;
            var query = Step.Start(new StepOptions("query of the import", Layer.Db, ""));
            Assert.NotEqual(Step.None, query);
            query.End();
            Place.Current = query;
            Assert.True(Place.IsInside);

            entry.EndedAt -= 595 * Stopwatch.Frequency;
            Assert.False(Place.IsInside);
        }
        finally
        {
            Place.Current = null;
        }
    }

    private sealed class Nowhere : IStepSink
    {
        public void Add(Step step, bool isEntry) { }
    }

    [Fact]
    public async Task A_job_that_ends_because_the_app_stops_is_no_failure()
    {
        var name = $"endless {Guid.NewGuid():N}";
        await using var app = await Measured.Run(builder => builder.Services.AddHostedService(_ => new Endless(name)), _ => { });
        await app.Stop();
        var job = await Measured.Until(() => Measured.Vittas.Spans.FirstOrDefault(span => span.Name == name));

        Assert.False(job.Failed());
    }

    private sealed class Endless(string name) : BackgroundService
    {
        protected override Task ExecuteAsync(CancellationToken stoppingToken) =>
            V.Job(name, () => Task.Delay(Timeout.Infinite, stoppingToken));
    }

    [Fact]
    public async Task Work_that_a_request_leaves_behind_still_belongs_to_it()
    {
        var (_, first) = await fixture.App.Get("/background");
        Assert.Equal("done", await Fixture.Left.Task);
        var seen = await Measured.Until(() =>
            Measured.Vittas.SpansOf(first.Root.TraceId.Hex()) is var spans && spans.Any(span => span.Name == "left behind") ? new Seen(spans) : null
        );

        Assert.Equal("GET /background > left behind", seen.PathTo("left behind"));
    }

    [Fact]
    public async Task An_exception_of_a_task_that_nobody_waited_for_is_sent()
    {
        var (_, seen) = await fixture.App.Get("/unobserved");
        var found = await Measured.Until(() =>
        {
            GC.Collect();
            GC.WaitForPendingFinalizers();
            return Measured.Vittas.Spans.FirstOrDefault(span => span.Get("fw.uncaught") is true && span.Status.Message == "nobody waits");
        });

        Assert.Equal("Task that nobody waited for", found.Name);
        Assert.False(seen.Root.Failed());
    }

    [Fact]
    public async Task A_job_has_a_trace_of_its_own_and_fails_with_its_exception()
    {
        var name = $"send receipts {Guid.NewGuid()}";
        await Assert.ThrowsAsync<InvalidOperationException>(() => V.Job(name, async () => { await Task.Yield(); throw new InvalidOperationException("no mail"); }));
        var root = await Measured.Until(() => Measured.Vittas.Spans.FirstOrDefault(span => span.Name == name));

        Assert.Equal("job", root.Layer());
        Assert.Equal(OpenTelemetry.Proto.Trace.V1.Span.Types.SpanKind.Consumer, root.Kind);
        Assert.Empty(root.ParentSpanId);
        Assert.True(root.Failed());
        Assert.Equal("no mail", root.Status.Message);
        Assert.Single(root.Events);
    }

    [Fact]
    public async Task A_message_goes_on_with_the_trace_of_who_sent_it()
    {
        IReadOnlyDictionary<string, string> headers = new Dictionary<string, string>();
        var (sender, receiver) = ($"send {Guid.NewGuid()}", $"receive {Guid.NewGuid()}");
        V.Job(sender, () => { headers = V.Headers(); });
        V.Job(receiver, () => 1, headers);
        var seen = await Measured.Trace(headers["traceparent"][3..35], 2);

        Assert.Equal($"{sender} > {receiver}", seen.PathTo(receiver));
        Assert.Empty(V.Headers());
    }

    [Fact]
    public async Task A_message_that_waited_for_long_starts_a_new_trace()
    {
        var name = $"late {Guid.NewGuid()}";
        var sentAt = DateTimeOffset.UtcNow.AddMinutes(-2).ToUnixTimeMilliseconds();
        V.Job(name, () => 1, new Dictionary<string, string> { ["TraceParent"] = "00-8af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01", ["Vittas-Sent-At"] = $"{sentAt}" });
        var root = await Measured.Until(() => Measured.Vittas.Spans.FirstOrDefault(span => span.Name == name));

        Assert.NotEqual("8af7651916cd43dd8448eb211c80319c", root.TraceId.Hex());
    }

    [Fact]
    public void Outside_of_a_request_work_runs_as_if_nothing_were_there()
    {
        Assert.Equal(3, V.Trace("nothing", () => 3));
        var thrown = Assert.Throws<ArgumentException>(() => V.Trace("nothing", new Action(() => throw new ArgumentException("own"))));
        Assert.Equal("own", thrown.Message);
        V.RecordError(thrown);
    }

    [Fact]
    public async Task Every_way_for_a_task_to_end_looks_the_same_from_outside()
    {
        using var stopped = new CancellationTokenSource();
        await stopped.CancelAsync();
        (string, Func<Task<int>>)[] ways =
        [
            ("result", async () => { await Task.Yield(); return 1; }),
            ("exception", async () => { await Task.Yield(); throw new InvalidOperationException("late"); }),
            ("cancelled", async () => { await Task.Yield(); stopped.Token.ThrowIfCancellationRequested(); return 1; }),
            ("cancelled at once", () => Task.FromCanceled<int>(stopped.Token)),
            ("failed at once", () => Task.FromException<int>(new ArgumentException("now"))),
            ("several", () => Task.WhenAll(Task.FromException<int>(new ArgumentException("a")), Task.FromException<int>(new IOException("b"))).ContinueWith(all => all.Result[0])),
        ];
        await V.Job("ways", async () =>
        {
            foreach (var (name, way) in ways)
            {
                var plain = way();
                var measured = V.Trace(name, way);
                await Task.WhenAny(plain, Task.Delay(1000));
                await ((Task)plain).ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
                await ((Task)measured).ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
                Assert.Equal(plain.Status, measured.Status);
                Assert.Equal(plain.Exception?.InnerExceptions.Select(each => (each.GetType(), each.Message)), measured.Exception?.InnerExceptions.Select(each => (each.GetType(), each.Message)));
                if (plain.IsCanceled)
                {
                    Assert.Equal(TokenOf(plain), TokenOf(measured));
                }
            }
        });
    }

    private static CancellationToken TokenOf(Task task)
    {
        try
        {
            task.GetAwaiter().GetResult();
            return default;
        }
        catch (OperationCanceledException cancelled)
        {
            return cancelled.CancellationToken;
        }
    }

    [Fact]
    public async Task A_ValueTask_is_used_only_once()
    {
        await V.Job("value tasks", async () =>
        {
            var source = new Once();
            Assert.Equal(5, await V.Trace("once", () => new ValueTask<int>(source, 0)));
            Assert.Equal(1, source.Results);
            await V.Trace("plain", () => ValueTask.CompletedTask);
        });
    }

    /// <summary>What a socket gives: a result that may be taken only one time.</summary>
    private sealed class Once : System.Threading.Tasks.Sources.IValueTaskSource<int>
    {
        public int Results;

        public int GetResult(short token) => Interlocked.Increment(ref Results) == 1 ? 5 : throw new InvalidOperationException("used twice");

        public System.Threading.Tasks.Sources.ValueTaskSourceStatus GetStatus(short token) =>
            Results == 0 ? System.Threading.Tasks.Sources.ValueTaskSourceStatus.Pending : System.Threading.Tasks.Sources.ValueTaskSourceStatus.Succeeded;

        public void OnCompleted(Action<object?> continuation, object? state, short token, System.Threading.Tasks.Sources.ValueTaskSourceOnCompletedFlags flags) =>
            Task.Run(() => continuation(state));
    }

    [Fact]
    public async Task Rounds_that_start_each_other_do_not_stay_in_memory()
    {
        var first = new List<WeakReference>();
        await V.Job("polling", () => Round(0));

        async Task Round(int number)
        {
            if (number < 300)
            {
                await V.Trace("round", async () => { await Task.Yield(); await Round(number + 1); });
            }
        }
        // It ended without an exception, and no step went deeper than the limit
        var spans = await Measured.Until(() => Measured.Vittas.Spans.Where(span => span.Name == "round").ToArray() is { Length: >= 100 } all ? all : null);
        Assert.Equal(100, spans.Length);
    }
}
