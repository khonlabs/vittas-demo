using System.Collections;
using System.Diagnostics;
using System.Reflection;
using System.Text.RegularExpressions;
using KhonLabs.VittasSdk.Core;
using KhonLabs.VittasSdk.Send;

namespace Tests;

/// <summary>
/// The models in <c>formal</c> were proven to be right. Here, the real classes go every way that the models can go, and
/// have to be in the same state after each step. So what was proven about the models is true for the code.
/// </summary>
/// <remarks>Run <c>formal/check.sh</c> first, which writes down the ways.</remarks>
public sealed partial class ModelTests
{
    private const BindingFlags Hidden = BindingFlags.Instance | BindingFlags.NonPublic;

    private sealed record State(string Id, Dictionary<string, string> Values);

    private sealed record Move(string Action, string[] Arguments, string To)
    {
        public bool Has(int argument) => Arguments[argument] == "TRUE";

        public int Number(int argument) => int.Parse(Arguments[argument]);
    }

    /// <summary>What TLC has written about a model.</summary>
    private sealed partial class Ways
    {
        private readonly Dictionary<string, State> states = [];
        private readonly Dictionary<string, List<Move>> moves = [];
        private readonly State start;

        [GeneratedRegex("""^(-?\d+) \[label="([^"]*)"(,style = filled)?""")]
        private static partial Regex Node { get; }

        [GeneratedRegex("""^(-?\d+) -> (-?\d+) \[label="(\w+)(?:\(([^)]*)\))?[",]""")]
        private static partial Regex Edge { get; }

        public Ways(string name)
        {
            var path = Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "formal", "out", $"{name}.dot");
            Assert.SkipUnless(File.Exists(path) || Environment.GetEnvironmentVariable("CI") != null, "Run formal/check.sh first");
            foreach (var line in File.ReadLines(path))
            {
                if (Edge.Match(line) is { Success: true } edge)
                {
                    var from = edge.Groups[1].Value;
                    moves.TryAdd(from, []);
                    moves[from].Add(new(edge.Groups[3].Value, edge.Groups[4].Value.Split(','), edge.Groups[2].Value));
                }
                else if (Node.Match(line) is { Success: true } node)
                {
                    // TLC breaks long lines
                    var values = node.Groups[2].Value.Replace("\\n", "").Replace(" ", "").Split("/\\\\")[1..]
                        .Select(value => value.Split('=', 2))
                        .ToDictionary(pair => pair[0], pair => pair[1]);
                    var state = new State(node.Groups[1].Value, values);
                    states[state.Id] = state;
                    if (node.Groups[3].Success)
                    {
                        start = state;
                    }
                }
            }
            Assert.NotNull(start);
        }

        /// <summary>Goes every move from every state, each time with new objects.</summary>
        /// <returns>How many states and moves there were.</returns>
        public (int States, int Moves) GoAll(Func<IEnumerable<Move>, Dictionary<string, string>> run)
        {
            var paths = new Dictionary<string, Move[]> { [start.Id] = [] };
            var next = new Queue<string>([start.Id]);
            var count = 0;
            while (next.TryDequeue(out var from))
            {
                foreach (var move in moves.GetValueOrDefault(from, []))
                {
                    Move[] path = [.. paths[from], move];
                    var expected = states[move.To].Values;
                    foreach (var (name, value) in run(path))
                    {
                        if (value.Replace(" ", "") != expected[name])
                        {
                            var way = string.Join(", ", path.Select(each => $"{each.Action}({string.Join(',', each.Arguments)})"));
                            Assert.Fail($"After {way}\n{name} is {value} and not {expected[name]}");
                        }
                    }
                    count++;
                    if (paths.TryAdd(move.To, path))
                    {
                        next.Enqueue(move.To);
                    }
                }
            }
            Assert.Equal(states.Count, paths.Count);
            return (states.Count, count);
        }
    }

    private static object? Read(object from, string field) =>
        (from.GetType().GetField(field, Hidden) ?? throw new MissingFieldException(field)).GetValue(from);

    private static string Set(IEnumerable<int> numbers) => $"{{{string.Join(", ", numbers.Order())}}}";

    private static string List(IEnumerable<object> all) => $"<<{string.Join(", ", all)}>>";

    private sealed class Item(int weight) : IItem
    {
        public string Scope => "";
        public int Weight => weight;

        public void Write(Protobuf output) { }
    }

    [Fact]
    public void A_lane_does_what_its_model_does_in_every_order()
    {
        var (states, moves) = new Ways("Lane").GoAll(path =>
        {
            var lane = new Lane(new object(), Signal.Traces, new Limits(2, 3, 3));
            foreach (var move in path)
            {
                switch (move.Action)
                {
                    case "Add":
                        lane.Add(new Item(move.Number(0)), move.Has(1));
                        break;
                    case "Take":
                        lane.Take();
                        break;
                    case "Post":
                        lane.Post(move.Number(0), move.Number(1) == 0 ? null : (ReadOnlyMemory<byte>?)new byte[move.Number(1)]);
                        break;
                    case "Settle":
                        Assert.NotNull(lane.First());
                        lane.Settle();
                        break;
                    case "TakeDropped":
                        lane.TakeDropped();
                        break;
                    default:
                        throw new InvalidOperationException(move.Action);
                }
            }
            // The numbers of the items follow from how many there are at each place, because all came in one after the other
            var number = (int)lane.Settled;
            var waiting = new List<object>();
            foreach (var batch in lane.Waiting)
            {
                var items = List(Enumerable.Range(number + 1, batch.Count).Cast<object>());
                waiting.Add($"[bytes |-> {batch.Bytes.Length}, items |-> {items}, followers |-> {batch.Followers}]");
                number += batch.Count + (int)batch.Followers;
            }
            var inHand = Enumerable.Range(number + 1, lane.InHand).Cast<object>();
            var collected = Enumerable.Range(number + 1 + lane.InHand, lane.Collected).Cast<object>();
            return new()
            {
                ["waiting"] = List(waiting),
                ["inHand"] = List(inHand),
                ["collected"] = List(collected),
                ["weight"] = $"{lane.Weight}",
                ["settled"] = $"{lane.Settled}",
                ["dropped"] = $"{lane.Dropped}",
                ["accepted"] = $"{lane.Accepted}",
            };
        });

        Assert.True(states > 5_000 && moves > 20_000, $"{states} states and {moves} moves");
    }

    [Fact]
    public void The_steps_of_a_request_do_what_their_model_does_in_every_order()
    {
        var (states, moves) = new Ways("StepsOfThree").GoAll(path =>
        {
            using var request = new Request();
            foreach (var move in path)
            {
                request.Do(move);
            }
            return request.Look();
        });

        Assert.True(states > 5_000 && moves > 20_000, $"{states} states and {moves} moves");
    }

    /// <summary>One request whose threads stand still wherever they do not hold the lock.</summary>
    private sealed class Request : IStepSink, IDisposable
    {
        private const int Count = 3;
        private readonly Entry entry;
        private readonly Step?[] steps = new Step?[Count + 1];
        private readonly List<object> sent = [];

        /// <summary>The threads that are about to decide a step, and stand still until they may go on.</summary>
        private readonly Dictionary<int, Stop> stops = [];

        public Request()
        {
            entry = new Entry(this, ActivityTraceId.CreateRandom());
            steps[1] = Step.StartEntry(Options(1, false), entry, ActivitySpanId.CreateRandom(), default);
        }

        private static StepOptions Options(int number, bool isLazy)
        {
            var options = new StepOptions($"{number}", Layer.Provider, "");
            return isLazy ? options.Lazy() : options;
        }

        public void Add(Step step, bool isEntry) => sent.Add(step.Name);

        /// <summary>Reading its message is what the SDK does between two times that it holds the lock.</summary>
        private sealed class Stop(Request request, int number) : Exception
        {
            private readonly SemaphoreSlim mayGoOn = new(0);
            private bool wentOn;

            public override string Message
            {
                get
                {
                    if (!wentOn && !request.isOver)
                    {
                        wentOn = true;
                        request.stops.Add(number, this);
                        request.standsStill.Release();
                        mayGoOn.Wait();
                    }
                    return "";
                }
            }

            public void GoOn() => mayGoOn.Release();
        }

        /// <summary>Nobody looks any more, so every thread may run to its end.</summary>
        private volatile bool isOver;

        private readonly SemaphoreSlim standsStill = new(0);

        /// <summary>Lets a thread work until it is done, or stands still at the next step.</summary>
        private void Run(Action work)
        {
            var thread = new Thread(() =>
            {
                work();
                standsStill.Release();
            }, 256 * 1024);
            thread.Start();
            Wait();
        }

        private void Wait() => Assert.True(standsStill.Wait(TimeSpan.FromSeconds(10)), "a thread hangs");

        private void GoOn(int number)
        {
            stops.Remove(number, out var stop);
            stop!.GoOn();
            Wait();
        }

        /// <summary>The first failure that waits when the request ends, and those behind it.</summary>
        private readonly Queue<int> batch = [];

        public void Do(Move move)
        {
            switch (move.Action)
            {
                case "Start":
                    steps[move.Number(0)] = Step.Start(Options(move.Number(0), move.Has(2)), steps[move.Number(1)]);
                    break;
                case "KeepStep":
                    steps[move.Number(0)]!.Keep();
                    break;
                case "EndWell":
                {
                    var step = steps[move.Number(0)]!;
                    var took = move.Has(1) ? 2 * Step.Notable : 0;
                    typeof(Step).GetField("stoppedAt", Hidden)!.SetValue(step, step.StartedAt + took);
                    step.End();
                    // A second time changes nothing
                    step.End(new InvalidOperationException());
                    break;
                }
                case "EndBadly":
                    Run(() => steps[move.Number(0)]!.End(new Stop(this, move.Number(0))));
                    break;
                case "EndRequest":
                    foreach (var number in Waiting)
                    {
                        batch.Enqueue(number);
                    }
                    Run(() => entry.Decide(Outcome.Failed));
                    // A connection is decided when the app accepts it and again when it is closed, which changes nothing
                    entry.Decide(Outcome.Succeeded);
                    break;
                case "DecideNext":
                    GoOn(batch.Dequeue());
                    break;
                case "DecideAlone":
                    GoOn(move.Number(0));
                    break;
                default:
                    throw new InvalidOperationException(move.Action);
            }
        }

        private IEnumerable<int> Waiting =>
            from object failed in (IEnumerable)Read(entry, "waiting")!
            select int.Parse(((Step)failed.GetType().GetProperty("Step")!.GetValue(failed)!).Name);

        private IEnumerable<int> Which(string field) =>
            Enumerable.Range(1, Count).Where(number => steps[number] is { } step && (bool)Read(step, field)!);

        public Dictionary<string, string> Look()
        {
            Assert.Equal(Which("isSent"), sent.Select(name => int.Parse((string)name)).Order());
            // Of those that the end of the request decides, only the first one can be next
            var isNext = batch.Take(1);
            return new()
            {
                ["around"] = List(
                    Enumerable.Range(1, Count).Select(object (number) =>
                        number == 1 ? 0
                        : steps[number] is { } step ? Array.FindIndex(steps, around => around?.Id == step.ParentId)
                        : Count + 1
                    )
                ),
                ["kept"] = Set(Which("isKept")),
                ["ended"] = Set(Which("hasEnded")),
                ["undecided"] = Set(Which("isUndecided")),
                ["waiting"] = List(Waiting.Cast<object>()),
                ["batch"] = List(batch.Cast<object>()),
                ["alone"] = Set(stops.Keys.Except(isNext)),
                ["over"] = (bool)Read(entry, "isDecided")! ? "TRUE" : "FALSE",
                ["sent"] = List(sent),
            };
        }

        public void Dispose()
        {
            isOver = true;
            foreach (var stop in stops.Values)
            {
                stop.GoOn();
            }
        }
    }
}
