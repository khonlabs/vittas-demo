using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using GreenDonut;
using HotChocolate;
using HotChocolate.Execution;
using HotChocolate.Subscriptions;
using HotChocolate.Types;
using Tests.Harness;

namespace Tests;

/// <summary>Hot Chocolate, where every request has the same address and status 200, and only the operation says what it is.</summary>
public sealed class GraphQLTests
{
    public sealed record Item(int Id)
    {
        public Task<string> GetNameAsync(NameLoader names) => names.LoadRequiredAsync(Id);
    }

    public sealed class NameLoader(IBatchScheduler scheduler, DataLoaderOptions options) : BatchDataLoader<int, string>(scheduler, options)
    {
        protected override Task<IReadOnlyDictionary<int, string>> LoadBatchAsync(IReadOnlyList<int> keys, CancellationToken token) =>
            KhonLabs.Vittas.Trace("load names", () => Task.FromResult<IReadOnlyDictionary<int, string>>(
                keys.Contains(9) ? throw new InvalidOperationException("no names today") : keys.ToDictionary(key => key, key => $"item {key}")
            ));
    }

    public sealed class Query
    {
        public string Ping() => "pong";

        public Item GetItem(int id) => new(id);

        public Item[] GetItems() => [new(1), new(2), new(3)];

        public string Crash() => throw new InvalidOperationException("it broke");

        public string Refuse() => throw new GraphQLException(ErrorBuilder.New().SetMessage("Not for you").SetCode("NOT_YOURS").Build());

        public string Missing() => null!;
    }

    public sealed class Mutation
    {
        public async Task<int> TickAsync(int id, [Service] ITopicEventSender sender)
        {
            await sender.SendAsync("ticks", id);
            return id;
        }
    }

    public sealed class Subscription
    {
        [Subscribe, Topic("ticks")]
        public int OnTick([EventMessage] int id) => id == 13 ? throw new InvalidOperationException("bad luck") : id;
    }

    private static Task<App> Run(bool withVittas = true, Func<IError, IError>? filter = null) =>
        Measured.Run(
            builder =>
            {
                var server = builder.Services.AddGraphQLServer()
                    .AddQueryType<Query>().AddMutationType<Mutation>().AddSubscriptionType<Subscription>()
                    .AddDataLoader<NameLoader>().AddInMemorySubscriptions();
                if (filter != null)
                {
                    server.AddErrorFilter(filter);
                }
            },
            app =>
            {
                app.UseWebSockets();
                app.MapGraphQL();
            },
            withVittas
        );

    private static Task<HttpResponseMessage> Ask(App app, string query) => app.Client.PostAsJsonAsync("/graphql", new { query });

    private static async Task<Seen> SeenOf(App app, string query, string name)
    {
        Assert.Equal(HttpStatusCode.OK, (await Ask(app, query)).StatusCode);
        var root = await Measured.Until(() => Measured.Vittas.Spans.FirstOrDefault(span => span.Name == name && span.Layer() is "request" or "job"));
        return new Seen(Measured.Vittas.SpansOf(root.TraceId.Hex()));
    }

    [Theory]
    [InlineData("query Named { ping }")]
    [InlineData("{ items { id name } }")]
    [InlineData("{ item(id: 9) { name } ping }")]
    [InlineData("{ crash }")]
    [InlineData("{ refuse }")]
    [InlineData("{ missing }")]
    [InlineData("{ nope }")]
    [InlineData("query {")]
    [InlineData("mutation { tick(id: 1) }")]
    [InlineData("{ __schema { queryType { name } } }")]
    public async Task The_answer_is_the_same_with_the_SDK(string query)
    {
        var answers = new List<string>();
        foreach (var withVittas in (bool[])[false, true])
        {
            await using var app = await Run(withVittas);
            var answer = await Ask(app, query);
            answers.Add($"{answer.StatusCode} {answer.Content.Headers} {await answer.Content.ReadAsStringAsync()}");
        }
        Assert.Equal(answers[0], answers[1]);
    }

    [Fact]
    public async Task A_request_is_called_after_its_operation_and_has_its_resolvers_and_DataLoaders()
    {
        await using var app = await Run();
        var seen = await SeenOf(app, "query ItemNames { items { id name } }", "query ItemNames");

        Assert.Equal("query", seen.Root.Get("graphql.operation.type"));
        Assert.Equal("ItemNames", seen.Root.Get("graphql.operation.name"));
        Assert.Equal("query ItemNames > route handler > Query.items", seen.PathTo("Query.items"));
        // Once for all three items
        Assert.Equal("query ItemNames > route handler > GraphQLTests.NameLoader > load names", seen.PathTo("load names"));
        Assert.False(seen.Has("Item.id"));
    }

    [Fact]
    public async Task An_operation_without_a_name_is_called_after_its_first_field()
    {
        await using var app = await Run();
        Assert.True((await SeenOf(app, "mutation { tick(id: 2) }", "mutation tick")).Has("Mutation.tick"));
    }

    [Theory]
    [InlineData("query CrashPlain { crash }", "query CrashPlain", "Query.crash", "it broke", false)]
    // An app often hides from its callers what went wrong
    [InlineData("query CrashHidden { crash }", "query CrashHidden", "Query.crash", "it broke", true)]
    [InlineData("query NoNames { item(id: 9) { name } }", "query NoNames", "load names", "no names today", false)]
    public async Task What_broke_in_a_resolver_is_a_failure_of_the_request_although_the_status_is_200(
        string query,
        string name,
        string step,
        string message,
        bool isHidden
    )
    {
        await using var app = await Run(filter: isHidden ? error => ErrorBuilder.New().SetMessage("Sorry").SetPath(error.Path).Build() : null);
        var seen = await SeenOf(app, query, name);

        Assert.True(seen.Root.Failed());
        Assert.Equal(message, seen.Root.Status.Message);
        var (thrower, exception) = seen.OnlyException;
        Assert.Equal(step, thrower.Name);
        Assert.Equal(message, Spans.ValueOf(exception.Attributes, "exception.message"));
    }

    [Fact]
    public async Task An_error_that_the_app_made_for_its_caller_is_no_failure()
    {
        await using var app = await Run();
        var seen = await SeenOf(app, "query Refused { refuse }", "query Refused");

        Assert.False(seen.Root.Failed());
        Assert.Equal("NOT_YOURS", seen["Query.refuse"].Get("error.type"));
    }

    [Fact]
    public async Task A_field_without_the_value_that_it_must_have_is_a_failure()
    {
        await using var app = await Run();
        var seen = await SeenOf(app, "query Nothing { missing }", "query Nothing");

        Assert.True(seen.Root.Failed());
        Assert.EndsWith("It was missing", seen.Root.Status.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("text/event-stream")]
    [InlineData("application/jsonl")]
    public async Task Each_event_of_a_subscription_is_a_job_and_the_open_request_is_not_slow(string type)
    {
        await using var app = await Run();
        using var request = new HttpRequestMessage(HttpMethod.Post, "/graphql") { Content = JsonContent.Create(new { query = "subscription Watch { onTick }" }) };
        request.Headers.Accept.ParseAdd(type);
        var traceId = ActivityTraceId.CreateRandom().ToString();
        request.Headers.Add("traceparent", $"00-{traceId}-{ActivitySpanId.CreateRandom()}-01");
        using var answer = await app.Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead);
        using var reader = new StreamReader(await answer.Content.ReadAsStreamAsync());
        await Ask(app, "mutation { tick(id: 7) }");
        await Ask(app, "mutation { tick(id: 13) }");
        var told = new List<string>();
        while (told.Count < 2)
        {
            var line = await reader.ReadLineAsync();
            Assert.NotNull(line);
            if (line.Contains("onTick", StringComparison.Ordinal))
            {
                told.Add(line);
            }
        }
        Assert.Contains("""{"onTick":7}""", told[0], StringComparison.Ordinal);

        // The answer is still open here
        var broken = await Measured.Until(() => Measured.Vittas.Spans.FirstOrDefault(span => span.Name == "subscription Watch" && span.Layer() == "job" && span.Failed()));
        Assert.Equal("bad luck", broken.Status.Message);
        Assert.Contains(Measured.Vittas.Spans, span => span.Name == "subscription Watch" && span.Layer() == "job" && !span.Failed());

        await Task.Delay(300);
        answer.Dispose();
        var seen = await Measured.Trace(traceId);
        var tookMs = (seen.Root.EndTimeUnixNano - seen.Root.StartTimeUnixNano) / 1e6;
        Assert.Equal("subscription Watch", seen.Root.Name);
        Assert.False(seen.Root.Failed());
        Assert.InRange((double)seen.Root.Get("fw.answered_ms")!, 0, tookMs - 300);
    }
}
