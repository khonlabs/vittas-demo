using System.ComponentModel.DataAnnotations;
using System.Runtime.CompilerServices;
using System.Security.Claims;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.Extensions.Options;

namespace Tests.Harness;

/// <summary>Uses about everything that ASP.NET Core has.</summary>
public static class ShopApp
{
    public static void Build(WebApplicationBuilder builder)
    {
        builder.Services.AddControllers();
        builder.Services.AddAuthentication("Test").AddScheme<AuthenticationSchemeOptions, TestAuth>("Test", null);
        builder.Services.AddAuthorizationBuilder().AddPolicy("admin", policy => policy.RequireRole("admin"));
        builder.Services.AddScoped<IOrders, Orders>();
        builder.Services.AddScoped<ByFactory>();
        builder.Services.AddProblemDetails();
        builder.Services.AddResponseCompression();
    }

    public static void Use(WebApplication app)
    {
        app.UseExceptionHandler("/error");
        app.UseStatusCodePagesWithReExecute("/status/{0}");
        app.UseMiddleware<TimingMiddleware>();
        app.UseMiddleware<ByFactory>();
        app.UseAuthentication();
        app.UseAuthorization();
        app.UseMiddleware<MaintenanceMiddleware>();
        app.Map("/branch", branch => branch.Run(context => context.Response.WriteAsync("from the branch")));
        app.MapControllers();
        app.Map("/error", (HttpContext context) => Results.Problem("sorry", statusCode: 500));
        app.MapGet("/status/{code}", (int code) => Results.Text($"page for {code}", statusCode: code));
        app.MapGet("/minimal/{id:int}", (int id, string? note) => new { id, note });
        app.MapPost("/minimal", (NewOrder order) => Results.Created($"/minimal/{order.Amount}", order)).AddEndpointFilter(
            async (context, next) => context.HttpContext.Request.Headers.ContainsKey("x-stop") ? Results.StatusCode(418) : await next(context)
        );
        app.MapGet("/named", Handlers.Named);
        app.MapGet("/admin", () => "secret").RequireAuthorization("admin");
        app.MapGet("/stream", Handlers.Stream);
        app.MapGet("/text", (HttpContext context) => context.Response.WriteAsync("plain text"));
        app.MapGet("/redirect", () => Results.Redirect("/text"));
        app.MapGet("/nocontent", () => Results.NoContent());
        app.MapGet("/half", async (HttpContext context) =>
        {
            await context.Response.WriteAsync("half of it");
            await context.Response.Body.FlushAsync();
            throw new InvalidOperationException("broke in the middle");
        });
        app.MapGet("/annotated", () =>
        {
            var card = new Card { Number = "4111 secret" };
            Validator.ValidateObject(card, new ValidationContext(card), true);
        });
        app.MapGet("/quick", () => "quick").ShortCircuit();
        app.MapGet("/file", () => Results.File(typeof(ShopApp).Assembly.Location, "application/octet-stream"));
        app.MapGet("/bytes", () => Results.Bytes(new byte[70_000]));
        app.MapGet("/headers", (HttpContext context) =>
        {
            context.Response.Headers["x-one"] = "1";
            context.Response.OnStarting(() => { context.Response.Headers["x-late"] = "2"; return Task.CompletedTask; });
            return "with headers";
        });
    }

    public static IEnumerable<HttpRequestMessage> Requests()
    {
        foreach (
            var path in (string[])
                [
                    "/orders", "/orders/7", "/orders/404", "/orders/boom", "/orders/abc", "/orders/late-boom", "/orders/text", "/orders/file",
                    "/orders/filtered", "/orders/stopped", "/orders/handled", "/orders/challenge", "/orders/resource", "/orders/result-boom",
                    "/minimal/3", "/minimal/3?note=hi", "/annotated", "/minimal/x", "/named", "/admin", "/stream", "/text", "/redirect", "/nocontent", "/half",
                    "/quick", "/file", "/bytes", "/headers", "/nothing", "/branch", "/branch/deep", "/text?maintenance=1", "/orders/view-bag", "/%20/..%2f",
                ]
        )
        {
            yield return new(HttpMethod.Get, path);
        }
        yield return new(HttpMethod.Head, "/text");
        yield return new(HttpMethod.Head, "/orders/7");
        yield return new(HttpMethod.Options, "/orders");
        yield return new(HttpMethod.Delete, "/text");
        yield return Json("/orders", """{"amount":5,"email":"a@b.co"}""");
        yield return Json("/orders", """{"amount":-5,"email":"nobody"}""");
        yield return Json("/orders", """{"amount":"many"}""");
        yield return Json("/orders", """{"amount":""");
        yield return Json("/orders", "");
        yield return Json("/minimal", """{"amount":5}""");
        yield return Json("/minimal", """{"amount":"x"}""");
        yield return With(Json("/minimal", """{"amount":5}"""), "x-stop", "1");
        yield return With(new(HttpMethod.Get, "/admin"), "x-role", "admin");
        yield return With(new(HttpMethod.Get, "/admin"), "x-role", "guest");
        yield return With(new(HttpMethod.Get, "/orders"), "Accept-Encoding", "gzip");
        yield return new(HttpMethod.Post, "/orders/form") { Content = new FormUrlEncodedContent([new("amount", "3"), new("email", "x@y.z")]) };
    }

    private static HttpRequestMessage Json(string path, string body) =>
        new(HttpMethod.Post, path) { Content = new StringContent(body, null, "application/json") };

    public static HttpRequestMessage With(HttpRequestMessage request, string name, string value)
    {
        request.Headers.TryAddWithoutValidation(name, value);
        return request;
    }
}

public sealed record NewOrder([Range(1, 100)] int Amount, [EmailAddress] string? Email = null);

public interface IOrders
{
    Task<int> Count();
    Task<int> Find(int id);
}

public sealed class Orders : IOrders
{
    public async Task<int> Count()
    {
        await Task.Delay(2);
        return 3;
    }

    public async Task<int> Find(int id)
    {
        await Task.Yield();
        return id == 404 ? throw new KeyNotFoundException($"no order {id}") : id;
    }
}

public static class Handlers
{
    public static string Named() => "named";

    public static async IAsyncEnumerable<int> Stream([EnumeratorCancellation] CancellationToken stop)
    {
        for (var index = 0; index < 3; index++)
        {
            await Task.Delay(1, stop);
            yield return index;
        }
    }
}

public sealed class TimingMiddleware(RequestDelegate next)
{
    public async Task InvokeAsync(HttpContext context)
    {
        await Task.Delay(2);
        await next(context);
    }
}

public sealed class ByFactory : IMiddleware
{
    public Task InvokeAsync(HttpContext context, RequestDelegate next) => next(context);
}

public sealed class MaintenanceMiddleware(RequestDelegate next)
{
    public Task Invoke(HttpContext context)
    {
        if (context.Request.Query.ContainsKey("maintenance"))
        {
            context.Response.StatusCode = 503;
            return context.Response.WriteAsync("back soon");
        }
        return next(context);
    }
}

public sealed class TestAuth(IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory logger, UrlEncoder encoder)
    : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
{
    protected override Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        var role = Request.Headers["x-role"].ToString();
        return Task.FromResult(
            role.Length == 0
                ? AuthenticateResult.NoResult()
                : AuthenticateResult.Success(new(new(new ClaimsIdentity([new(ClaimTypes.Role, role)], "Test")), "Test"))
        );
    }
}

[ApiController]
[Route("orders")]
public sealed class OrdersController(IOrders orders) : ControllerBase
{
    [HttpGet]
    public async Task<object> List() => new { count = await orders.Count() };

    [HttpGet("{id:int}")]
    public async Task<ActionResult<object>> Get(int id)
    {
        try
        {
            return new { id = await orders.Find(id) };
        }
        catch (KeyNotFoundException)
        {
            return NotFound();
        }
    }

    [HttpGet("boom")]
    public IActionResult Boom() => throw new InvalidOperationException("order broke");

    [HttpGet("late-boom")]
    public async Task<IActionResult> LateBoom()
    {
        await Task.Delay(1);
        throw new InvalidOperationException("order broke later");
    }

    [HttpGet("text")]
    public string Text() => "text of a controller";

    [HttpGet("file")]
    public IActionResult Download() => File("content"u8.ToArray(), "text/plain", "order.txt");

    [HttpGet("filtered")]
    [SlowFilter]
    public string Filtered() => "filtered";

    [HttpGet("stopped")]
    [StoppingFilter]
    public string Stopped() => "never";

    [HttpGet("handled")]
    [TypeFilter<HandlingFilter>]
    public string Handled() => throw new ArgumentException("handled by a filter");

    [HttpGet("resource")]
    [ServiceFilterLike]
    public string Resource() => "resource";

    [HttpGet("result-boom")]
    public IActionResult ResultBoom() => new BrokenResult();

    [HttpGet("challenge")]
    [Authorize]
    public string Members() => "never";

    [HttpGet("view-bag")]
    public IActionResult Accepting() => Accepted(new { ok = true });

    [HttpPost]
    public object Create(NewOrder order) => new { order.Amount };

    [HttpPost("form")]
    public object Form([FromForm] NewOrder order) => new { order.Amount, order.Email };
}

public sealed class SlowFilter : ActionFilterAttribute
{
    public override async Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next)
    {
        await Task.Delay(2);
        await next();
        await Task.Delay(2);
    }
}

public sealed class StoppingFilter : ActionFilterAttribute
{
    public override void OnActionExecuting(ActionExecutingContext context) => context.Result = new StatusCodeResult(409);
}

public sealed class HandlingFilter : IExceptionFilter
{
    public void OnException(ExceptionContext context) => context.Result = new ObjectResult(new { handled = true }) { StatusCode = 422 };
}

public sealed class ServiceFilterLike : Attribute, IAsyncResourceFilter
{
    public async Task OnResourceExecutionAsync(ResourceExecutingContext context, ResourceExecutionDelegate next)
    {
        context.HttpContext.Response.Headers["x-resource"] = "before";
        await next();
    }
}

public sealed class BrokenResult : IActionResult
{
    public Task ExecuteResultAsync(ActionContext context) => throw new NotSupportedException("cannot write this");
}

public sealed class Card
{
    [CreditCard(ErrorMessage = "4111 secret is no card")]
    public string Number { get; set; } = "";
}
