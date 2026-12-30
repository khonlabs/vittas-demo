using System.Net;
using OpenTelemetry.Proto.Trace.V1;
using Tests.Harness;

namespace Tests;

/// <summary>What Vittas gets about the requests of an app that uses about everything of ASP.NET Core.</summary>
public sealed class ShopTests(ShopFixture shop) : IClassFixture<ShopFixture>
{
    [Fact]
    public async Task A_request_is_named_after_its_route_and_goes_on_with_the_trace_of_its_caller()
    {
        var request = new HttpRequestMessage(HttpMethod.Get, "/orders/7");
        request.Headers.Add("traceparent", "00-1af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01");
        await shop.App.Client.SendAsync(request);
        var root = (await Measured.Trace("1af7651916cd43dd8448eb211c80319c")).Root;

        Assert.Equal("GET /orders/{id:int}", root.Name);
        Assert.Equal("b7ad6b7169203331", root.ParentSpanId.Hex());
        Assert.Equal(Span.Types.SpanKind.Server, root.Kind);
        Assert.Equal("GET", root.Get("http.request.method"));
        Assert.Equal("/orders/{id:int}", root.Get("http.route"));
        Assert.Equal("/orders/:id", root.Get("url.path"));
        Assert.Equal(200L, root.Get("http.response.status_code"));
        Assert.Equal((long)"""{"id":7}""".Length, root.Get("http.response.body.size"));
        Assert.Equal("127.0.0.1", root.Get("server.address"));
        Assert.Equal("aspnet", root.Get("fw.name"));
    }

    [Fact]
    public async Task Each_middleware_filter_and_method_that_a_request_passes_through_is_a_step()
    {
        var (_, seen) = await shop.App.Get("/orders/filtered");

        Assert.Equal(
            ["TimingMiddleware", "ByFactory", "MaintenanceMiddleware", "SlowFilter", "OrdersController.Filtered", "SlowFilter after next()"],
            seen.OfApp
        );
        Assert.Equal("action filter", seen["SlowFilter"].Get("fw.native"));
        Assert.Equal("middleware", seen["SlowFilter"].Layer());
        Assert.Equal("controller action", seen["OrdersController.Filtered"].Get("fw.native"));
        Assert.Equal("handler", seen["OrdersController.Filtered"].Layer());
        Assert.Equal("Tests.Harness", seen["OrdersController.Filtered"].Get("fw.module"));
        Assert.All(seen.Spans.Where(span => span != seen.Root), span => Assert.Equal(seen.Root.SpanId, span.ParentSpanId));
        Assert.All(seen.Spans.Where(span => span != seen.Root), span => Assert.Equal(Span.Types.SpanKind.Internal, span.Kind));
    }

    [Fact]
    public async Task Steps_of_one_request_never_overlap()
    {
        var (_, seen) = await shop.App.Get("/orders/filtered");
        var steps = seen.Spans.Where(span => span != seen.Root).OrderBy(span => span.StartTimeUnixNano).ToArray();

        Assert.All(steps.Zip(steps.Skip(1)), pair => Assert.True(pair.First.EndTimeUnixNano <= pair.Second.StartTimeUnixNano));
        Assert.All(steps, step => Assert.InRange(step.StartTimeUnixNano, seen.Root.StartTimeUnixNano, seen.Root.EndTimeUnixNano));
        Assert.All(steps, step => Assert.InRange(step.EndTimeUnixNano, step.StartTimeUnixNano, seen.Root.EndTimeUnixNano));
    }

    [Theory]
    [InlineData("/named", "Handlers.Named")]
    [InlineData("/stream", "Handlers.Stream")]
    [InlineData("/text", "route handler")]
    public async Task The_function_of_a_minimal_API_is_a_step(string path, string name)
    {
        var (_, seen) = await shop.App.Get(path);

        Assert.Equal("handler", seen[name].Layer());
        Assert.Equal("endpoint", seen[name].Get("fw.native"));
        Assert.Equal($"GET {path}", seen.Root.Name);
    }

    [Theory]
    [InlineData("/orders/boom", "OrdersController.Boom", "order broke")]
    [InlineData("/orders/late-boom", "OrdersController.LateBoom", "order broke later")]
    public async Task An_exception_is_sent_once_with_the_step_that_threw_it(string path, string step, string message)
    {
        var (answer, seen) = await shop.App.Get(path);

        Assert.Equal(HttpStatusCode.InternalServerError, answer.StatusCode);
        var (thrower, exception) = seen.OnlyException;
        Assert.Equal(step, thrower.Name);
        Assert.Equal("System.InvalidOperationException", Spans.ValueOf(exception.Attributes, "exception.type"));
        Assert.Equal(message, Spans.ValueOf(exception.Attributes, "exception.message"));
        var stack = (string)Spans.ValueOf(exception.Attributes, "exception.stacktrace")!;
        Assert.StartsWith($"System.InvalidOperationException: {message}\n   at Tests.Harness.OrdersController.", stack);
        Assert.Contains("ShopApp.cs:line ", stack);
        Assert.DoesNotContain("KhonLabs", stack);
        Assert.True(seen.Root.Failed());
        Assert.Equal(message, seen.Root.Status.Message);
        // The page for the error passes through all of it again, and nothing of that failed
        Assert.Equal([step, seen.Root.Name], seen.Spans.Where(span => span.Failed()).OrderByDescending(span => span.StartTimeUnixNano).Select(span => span.Name));
        Assert.Equal($"GET {path}", seen.Root.Name);
    }

    [Fact]
    public async Task An_answer_that_cannot_be_written_is_the_failure_of_that_step()
    {
        var (_, seen) = await shop.App.Get("/orders/result-boom");

        Assert.Equal("write response", seen.OnlyException.Step.Name);
        Assert.Equal("cannot write this", seen.Root.Status.Message);
    }

    [Fact]
    public async Task An_answer_that_breaks_in_the_middle_is_a_failure_although_its_status_was_fine()
    {
        var request = new HttpRequestMessage(HttpMethod.Get, "/half");
        request.Headers.Add("traceparent", "00-2af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01");
        await Assert.ThrowsAsync<HttpRequestException>(() => shop.App.Client.SendAsync(request));
        var seen = await Measured.Trace("2af7651916cd43dd8448eb211c80319c");

        Assert.Equal(200L, seen.Root.Get("http.response.status_code"));
        Assert.True(seen.Root.Failed());
        Assert.Equal("broke in the middle", seen.Root.Status.Message);
    }

    [Fact]
    public async Task An_exception_that_the_app_turns_into_an_answer_is_no_failure()
    {
        var (answer, seen) = await shop.App.Get("/orders/handled");

        Assert.Equal(HttpStatusCode.UnprocessableEntity, answer.StatusCode);
        Assert.DoesNotContain(seen.Spans, span => span.Failed() || span.Events.Count > 0);
        Assert.Equal("System.ArgumentException", seen["OrdersController.Handled"].Get("error.type"));
        Assert.Equal("exception filter", seen["HandlingFilter"].Get("fw.native"));
    }

    [Fact]
    public async Task A_middleware_that_answers_is_the_last_step_and_a_503_is_a_failure()
    {
        var (_, seen) = await shop.App.Get("/text?maintenance=1");

        Assert.Equal("MaintenanceMiddleware", seen.OfApp.Last());
        Assert.False(seen.Has("route handler"));
        Assert.True(seen.Root.Failed());
        Assert.Equal(503L, seen.Root.Get("http.response.status_code"));
    }

    [Theory]
    [InlineData(null, 401)]
    [InlineData("guest", 403)]
    [InlineData("admin", 200)]
    public async Task Checking_who_someone_is_is_a_guard(string? role, int status)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, "/admin");
        var (_, seen) = await shop.App.Send(role == null ? request : ShopApp.With(request, "x-role", role));

        Assert.Equal((long)status, seen.Root.Get("http.response.status_code"));
        Assert.False(seen.Root.Failed());
        Assert.All(seen.Spans.Where(span => span.Name.StartsWith("Auth", StringComparison.Ordinal)), span => Assert.Equal("guard", span.Layer()));
        Assert.True(status == 200 || seen.Has("AuthorizationMiddleware"));
    }

    [Theory]
    [InlineData("""{"amount":-5,"email":"secret-value"}""", "Amount: Range|Email: EmailAddress")]
    [InlineData("""{"amount":"secret-value"}""", "Amount: Expected number")]
    [InlineData("", "order: Required")]
    public async Task Input_that_a_controller_refuses_shows_the_fields_and_rules_but_never_the_values(string body, string fields)
    {
        var (answer, seen) = await shop.App.Send(
            new(HttpMethod.Post, "/orders") { Content = new StringContent(body, null, "application/json") }
        );

        Assert.Equal(HttpStatusCode.BadRequest, answer.StatusCode);
        var step = seen["bind arguments"];
        Assert.Equal("pipe", step.Layer());
        Assert.Equal(fields.Split('|'), ((string)step.Get("fw.invalid")!).Split('\n').Order());
        Assert.DoesNotContain("secret-value", string.Join(' ', seen.Spans));
        Assert.False(seen.Root.Failed());
    }

    [Theory]
    [InlineData("""{"amount":"secret-value"}""", "order: Expected NewOrder")]
    [InlineData("", "order: Not valid")]
    public async Task Input_that_a_minimal_API_refuses_shows_the_argument(string body, string field)
    {
        var (_, seen) = await shop.App.Send(
            new(HttpMethod.Post, "/minimal") { Content = new StringContent(body, null, "application/json") }
        );

        Assert.Equal(field, seen.Spans.First(span => span.Get("fw.invalid") != null).Get("fw.invalid"));
        Assert.DoesNotContain("secret-value", string.Join(' ', seen.Spans));
        Assert.False(seen.Root.Failed());
    }

    [Fact]
    public async Task The_message_of_a_validator_is_not_sent_because_it_can_have_the_value_in_it()
    {
        var (_, seen) = await shop.App.Get("/annotated");

        Assert.Equal("Number: CreditCard", seen.OnlyException.Step.Get("fw.invalid"));
        Assert.Equal("Invalid input at Number: CreditCard", seen.Root.Status.Message);
        // Not in the times, which can have any digits
        Assert.DoesNotContain("4111", string.Join(' ', seen.Spans.Select(span => $"{span.Name} {span.Attributes} {span.Status} {string.Join(' ', span.Events.Select(happened => happened.Attributes))}")));
    }

    [Fact]
    public async Task A_path_that_leads_nowhere_does_not_become_a_route()
    {
        var (_, seen) = await shop.App.Get("/orders/abc");

        Assert.Equal("GET", seen.Root.Name);
        Assert.Null(seen.Root.Get("http.route"));
        Assert.Equal(404L, seen.Root.Get("http.response.status_code"));
        Assert.False(seen.Root.Failed());
    }

    [Fact]
    public async Task Many_requests_at_once_do_not_get_the_steps_of_each_other()
    {
        string[] paths = ["/orders/7", "/orders/filtered", "/orders/boom", "/named", "/text", "/minimal/3"];
        string[] handlers = ["OrdersController.Get", "OrdersController.Filtered", "OrdersController.Boom", "Handlers.Named", "route handler", "route handler"];
        await Parallel.ForAsync(
            0,
            600,
            new ParallelOptions { MaxDegreeOfParallelism = 32 },
            async (index, _) =>
            {
                var (_, seen) = await shop.App.Get(paths[index % paths.Length]);
                // The page for an error passes through it again
                Assert.Equal(index % paths.Length == 2 ? 2 : 1, seen.Names.Count(name => name == "TimingMiddleware"));
                Assert.Equal(handlers[index % paths.Length], seen.Spans.Where(span => span.Layer() == "handler").MinBy(span => span.StartTimeUnixNano)!.Name);
            }
        );
    }
}

public sealed class ShopFixture : IAsyncLifetime
{
    public App App { get; private set; } = null!;

    public async ValueTask InitializeAsync() => App = await Measured.Run(ShopApp.Build, ShopApp.Use);

    public ValueTask DisposeAsync() => App.DisposeAsync();
}
