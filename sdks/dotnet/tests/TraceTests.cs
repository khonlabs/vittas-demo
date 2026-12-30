using OpenTelemetry.Proto.Trace.V1;
using Tests.Harness;
using V = KhonLabs.Vittas;

namespace Tests;

/// <summary>
/// How services and jobs stay in one trace. Each app is a process of its own, because the SDK leaves more to an app that
/// has loaded OpenTelemetry, as this one has.
/// </summary>
public sealed class TraceTests
{
    private const uint HasLocalParent = 0x100;
    private const uint HasRemoteParent = 0x300;

    [Theory]
    [InlineData("00-7af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-00", 0)]
    [InlineData("00-7af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01", 1)]
    [InlineData(null, 1)]
    public async Task What_the_caller_said_about_keeping_a_trace_goes_on_and_Vittas_still_gets_all_of_it(string? caller, int flag)
    {
        await using var vittas = await FakeVittas.Start();
        await using var one = StartedApp.Start("web", StartedApp.Variables(vittas));
        await using var other = StartedApp.Start("web", StartedApp.Variables(vittas));
        using var client = await one.Client();
        using var behind = await other.Client();
        var told = await Ask(client.BaseAddress!, $"/ask?url={behind.BaseAddress}flag", caller);
        await one.Stop();
        await other.Stop();

        Assert.Equal(flag, Flag(told));
        var seen = new Seen(vittas.SpansOf(told.Split('-')[1]));
        Assert.Equal("GET /ask > route handler > GET 127.0.0.1 > GET /flag > route handler", Path(seen, seen.Spans.Single(span => span.Name == "GET /flag")) + " > route handler");
        Assert.Equal(caller != null, seen["GET /ask"].Flags == HasRemoteParent);
        Assert.Equal(HasRemoteParent, seen["GET /flag"].Flags);
        Assert.All(seen.Spans.Where(span => span.Layer() != "request"), span => Assert.Equal(HasLocalParent, span.Flags));
    }

    private static string Path(Seen seen, Span span)
    {
        var name = span.Layer() == "external" ? "GET 127.0.0.1" : span.Name;
        return seen.Spans.FirstOrDefault(other => other.SpanId == span.ParentSpanId) is { } parent ? $"{Path(seen, parent)} > {name}" : name;
    }

    [Fact]
    public async Task A_job_passes_on_the_trace_and_the_flag_of_its_message()
    {
        await using var vittas = await FakeVittas.Start();
        await using var app = StartedApp.Start("web", StartedApp.Variables(vittas));
        using var client = await app.Client();
        var told = (await client.GetStringAsync($"/job?url={client.BaseAddress}flag")).Split(' ');
        await app.Stop();

        var seen = new Seen(vittas.SpansOf("9af7651916cd43dd8448eb211c80319c"));
        Assert.Equal("00-9af7651916cd43dd8448eb211c80319c-", told[0][..36]);
        Assert.EndsWith("-00", told[0], StringComparison.Ordinal);
        Assert.EndsWith("-00", told[1], StringComparison.Ordinal);
        Assert.StartsWith("ask later > ", seen.PathTo("GET /flag"), StringComparison.Ordinal);
        Assert.Equal(HasRemoteParent, seen["ask later"].Flags);
    }

    [Theory]
    [InlineData("0", null, 0)]
    [InlineData("0", "00-8af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01", 0)]
    [InlineData("1", null, 1)]
    [InlineData("1", "00-8af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-00", 1)]
    public async Task An_app_that_samples_with_OpenTelemetry_tells_the_next_service_what_that_decided(string sampled, string? caller, int flag)
    {
        await using var vittas = await FakeVittas.Start();
        await using var app = StartedApp.Start("opentelemetry", [.. StartedApp.Variables(vittas), ("SAMPLED", sampled)]);
        using var client = await app.Client();
        var told = await Ask(client.BaseAddress!, $"/tell?url={client.BaseAddress}flag", caller);
        await app.Stop();

        Assert.Equal(3, told.Split(' ').Length);
        Assert.All(told.Split(' '), header => Assert.Equal(flag, Flag(header)));
        // The client is one that only Vittas measures, and it gets the whole trace either way
        var spans = vittas.SpansOf(told.Split('-')[1]);
        Assert.Contains(spans, span => span.Name == "GET /flag" && spans.Any(call => call.SpanId == span.ParentSpanId && call.Layer() == "external"));
    }

    [Theory]
    [InlineData("00-8af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-00", 0)]
    [InlineData("00-8af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01", 1)]
    public async Task An_OpenTelemetry_that_does_not_look_at_requests_leaves_the_word_of_the_caller(string caller, int flag)
    {
        await using var vittas = await FakeVittas.Start();
        await using var app = StartedApp.Start("opentelemetry", StartedApp.Variables(vittas));
        using var client = await app.Client();
        var told = await Ask(client.BaseAddress!, $"/tell?url={client.BaseAddress}flag", caller);
        await app.Stop();

        Assert.All(told.Split(' ')[..2], header => Assert.Equal(flag, Flag(header)));
    }

    /// <summary>Without what the client of this process would add.</summary>
    private static async Task<string> Ask(Uri address, string path, string? caller)
    {
        using var client = new HttpClient(new SocketsHttpHandler { ActivityHeadersPropagator = null }) { BaseAddress = address };
        using var request = new HttpRequestMessage(HttpMethod.Get, path);
        if (caller != null)
        {
            request.Headers.Add("traceparent", caller);
        }
        return await (await client.SendAsync(request)).Content.ReadAsStringAsync();
    }

    // The other bits say something else, and .NET 11 uses one of them
    private static int Flag(string header) => Convert.ToInt32(header[^2..], 16) & 1;

    [Fact]
    public async Task Each_job_that_another_job_asks_for_counts_on_its_own_in_the_same_trace()
    {
        Databases.Need(5672);
        await using var vittas = await FakeVittas.Start();
        await using var app = StartedApp.Start("rabbitmq", [.. StartedApp.Variables(vittas), ("RabbitMq", Databases.RabbitMq)]);
        using var client = await app.Client();
        await client.GetAsync("/send");
        for (var round = 0; round < 100 && vittas.Spans.Count(IsMessage) < 4; round++)
        {
            await Task.Delay(100);
        }
        await app.Stop();

        var messages = vittas.Spans.Where(IsMessage).ToArray();
        Assert.Equal(4, messages.Length);
        Assert.All(messages, job => Assert.Equal(HasRemoteParent, job.Flags));
        Assert.All(messages, job => Assert.Contains(vittas.SpansOf(job.TraceId.Hex()), parent => parent.SpanId == job.ParentSpanId));

        static bool IsMessage(Span span) => span.Get("fw.native") is "RabbitMQ consumer";
    }

    [Fact]
    public async Task A_job_without_headers_starts_a_trace_that_a_second_one_goes_on_with()
    {
        await using var app = await Measured.Run(_ => { });
        IReadOnlyDictionary<string, string> first = null!, second = null!;
        V.Job("first", () => first = V.Headers());
        V.Job("second", () => second = V.Headers(), first);
        V.Job("third", () => { }, second);
        var seen = await Measured.Trace(first["traceparent"].Split('-')[1], 3);

        Assert.Equal("first > second > third", seen.PathTo("third"));
        Assert.Equal([HasLocalParent, HasRemoteParent, HasRemoteParent], new[] { "first", "second", "third" }.Select(name => seen[name].Flags));
        Assert.EndsWith("-01", second["traceparent"], StringComparison.Ordinal);
    }
}
