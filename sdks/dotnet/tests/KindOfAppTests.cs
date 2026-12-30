using System.ComponentModel.DataAnnotations;
using System.Diagnostics;
using System.Net;
using FluentValidation;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.Mvc.RazorPages;
using Microsoft.AspNetCore.TestHost;
using Tests.Harness;

namespace Tests;

public sealed class HomeController : Controller
{
    public async Task<IActionResult> Index(int? id)
    {
        await Task.Delay(5);
        return View(model: $"{id}");
    }

    public IActionResult Missing() => View("nowhere");

    [KindOfAppTests.Outer(Order = 1)]
    [KindOfAppTests.Refusing(Order = 2)]
    public string Guarded() => "never";

    [HttpPost]
    public IActionResult Buy([Range(1, 9)] int count) => ModelState.IsValid ? Ok() : BadRequest();
}

public sealed class StockModel : PageModel
{
    public string Shelf { get; private set; } = "";
    public bool Fails { get; private set; }

    public async Task OnGetAsync(string shelf, bool fails)
    {
        await Task.Delay(5);
        (Shelf, Fails) = (shelf, fails);
    }

    public IActionResult OnPost([Range(1, 9)] int count) => ModelState.IsValid ? new OkResult() : BadRequest();
}

/// <summary>Each way to write an app of ASP.NET Core that the shop does not use.</summary>
public sealed class KindOfAppTests
{
    private static Task<App> RunViews() =>
        Measured.Run(
            builder =>
            {
                builder.Services.AddControllersWithViews();
                builder.Services.AddRazorPages(pages => pages.Conventions.ConfigureFilter(new IgnoreAntiforgeryTokenAttribute()));
            },
            app =>
            {
                app.MapControllerRoute("default", "{controller=Home}/{action=Index}/{id?}");
                app.MapRazorPages();
            }
        );

    [Fact]
    public async Task A_request_with_a_conventional_route_is_named_after_its_controller()
    {
        await using var app = await RunViews();
        var (answer, seen) = await app.Get("/Home/Index/7");
        var (_, start) = await app.Get("/");

        Assert.Contains("<h1>Hello 7</h1>", await answer.Content.ReadAsStringAsync());
        Assert.Equal("GET /Home/Index/{id?}", seen.Root.Name);
        Assert.Equal("GET /Home/Index/{id?}", start.Root.Name);
        Assert.Contains("HomeController.Index", seen.OfApp);
        Assert.Contains(seen.Names, name => name == "write response");
    }

    [Fact]
    public async Task A_view_that_does_not_exist_is_the_failure_of_writing_the_answer()
    {
        await using var app = await RunViews();
        var (answer, seen) = await app.Get("/Home/Missing");

        Assert.Equal(HttpStatusCode.InternalServerError, answer.StatusCode);
        Assert.Equal("write response", seen.OnlyException.Step.Name);
        Assert.Contains("nowhere", seen.Root.Status.Message);
    }

    [Fact]
    public async Task The_handler_of_a_Razor_Page_is_a_step_and_so_is_what_breaks_in_its_page()
    {
        await using var app = await RunViews();
        var (answer, good) = await app.Get("/stock/tea");
        var (_, bad) = await app.Get("/stock/tea?fails=true");

        Assert.Contains("tea is full", await answer.Content.ReadAsStringAsync());
        Assert.Equal("GET /stock/{shelf}", good.Root.Name);
        Assert.Equal("page handler", good["StockModel.OnGetAsync"].Get("fw.native"));
        Assert.Equal("write response", bad.OnlyException.Step.Name);
        Assert.Equal("page broke", bad.Root.Status.Message);
    }

    [Theory]
    [InlineData("/stock/tea")]
    [InlineData("/Home/Buy")]
    public async Task Input_that_breaks_the_rule_of_a_parameter_shows_both(string path)
    {
        await using var app = await RunViews();
        var (answer, seen) = await app.Send(
            new(HttpMethod.Post, path) { Content = new FormUrlEncodedContent([new("count", "-777")]) }
        );

        Assert.Equal(HttpStatusCode.BadRequest, answer.StatusCode);
        Assert.Contains(seen.Spans, span => span.Get("fw.invalid") is "count: Range");
        Assert.DoesNotContain("-777", string.Join(' ', seen.Spans));
    }

    [Fact]
    public async Task A_filter_that_throws_is_the_step_that_failed()
    {
        await using var app = await RunViews();
        var (_, seen) = await app.Get("/Home/Guarded");

        Assert.Equal("KindOfAppTests.Refusing", seen.OnlyException.Step.Name);
        Assert.Equal("filter broke", seen.Root.Status.Message);
        Assert.DoesNotContain(seen.Spans, span => span.Name == "KindOfAppTests.Outer" && span.Failed());
    }

    /// <summary>MVC tells this one that something else has thrown.</summary>
    public sealed class Outer : ActionFilterAttribute;

    public sealed class Refusing : ActionFilterAttribute
    {
        public override void OnActionExecuting(ActionExecutingContext context) => throw new InvalidOperationException("filter broke");
    }

    [Fact]
    public async Task An_app_under_a_path_of_its_own_has_it_in_its_routes()
    {
        await using var app = await Measured.Run(app =>
        {
            app.UsePathBase("/Shop");
            app.UseRouting();
            app.MapGet("/", () => "start");
            app.MapGet("/tea/{id}", (string id) => id);
        });

        Assert.Equal("GET /shop/tea/{id}", (await app.Get("/shop/tea/3")).Seen.Root.Name);
        Assert.Equal("GET /shop", (await app.Get("/shop")).Seen.Root.Name);
    }

    public sealed record Customer(string Email, int Age, string[] Tags);

    public sealed class CustomerValidator : AbstractValidator<Customer>
    {
        public CustomerValidator()
        {
            RuleFor(customer => customer.Email).EmailAddress().WithMessage(customer => $"{customer.Email} is wrong");
            RuleFor(customer => customer.Age).GreaterThan(17);
            RuleForEach(customer => customer.Tags).MaximumLength(3);
        }
    }

    [Fact]
    public async Task What_FluentValidation_throws_shows_fields_and_rules_but_never_the_values()
    {
        await using var app = await Measured.Run(
            builder => builder.Services.AddSingleton<IValidator<Customer>, CustomerValidator>(),
            app =>
            {
                app.Use(async (context, next) =>
                {
                    try
                    {
                        await next();
                    }
                    catch (FluentValidation.ValidationException)
                    {
                        context.Response.StatusCode = 400;
                    }
                });
                app.MapPost("/", async (Customer customer, IValidator<Customer> validator) =>
                {
                    await KhonLabs.Vittas.Trace("validate", () => validator.ValidateAndThrowAsync(customer));
                    return "fine";
                });
            }
        );
        var (answer, seen) = await app.Post("/", new Customer("secret-ada", 12, ["ok", "far too long"]));

        Assert.Equal(HttpStatusCode.BadRequest, answer.StatusCode);
        const string fields = "Email: Email\nAge: GreaterThan\nTags.*: MaximumLength";
        Assert.Equal(fields, seen["validate"].Get("fw.invalid"));
        Assert.Equal(fields, seen["route handler"].Get("fw.invalid"));
        Assert.False(seen["validate"].Failed());
        Assert.Equal("Invalid input at Email: Email, Age: GreaterThan, Tags.*: MaximumLength", seen["validate"].Status.Message);
        Assert.DoesNotContain("secret-ada", string.Join(' ', seen.Spans));
    }

    [Fact]
    public async Task An_app_in_a_test_server_works_and_is_measured()
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddVittas(Measured.Configure);
        await using var app = builder.Build();
        app.MapGet("/tested", () => "yes");
        await app.StartAsync();
        var traceId = ActivityTraceId.CreateRandom().ToString();
        var request = new HttpRequestMessage(HttpMethod.Get, "/tested");
        request.Headers.Add("traceparent", $"00-{traceId}-b7ad6b7169203331-01");
        var answer = await app.GetTestClient().SendAsync(request);

        Assert.Equal("yes", await answer.Content.ReadAsStringAsync());
        Assert.Equal("GET /tested", (await Measured.Trace(traceId)).Root.Name);
    }

    [Fact]
    public async Task An_app_with_a_startup_class_is_measured()
    {
        using var host = Host.CreateDefaultBuilder()
            .ConfigureWebHostDefaults(web => web.UseUrls("http://127.0.0.1:0").UseStartup<Startup>())
            .Build();
        await host.StartAsync();
        var address = host.Services.GetRequiredService<Microsoft.AspNetCore.Hosting.Server.IServer>()
            .Features.Get<Microsoft.AspNetCore.Hosting.Server.Features.IServerAddressesFeature>()!.Addresses.First();
        var traceId = ActivityTraceId.CreateRandom().ToString();
        using var client = new HttpClient();
        client.DefaultRequestHeaders.Add("traceparent", $"00-{traceId}-b7ad6b7169203331-01");
        await client.GetStringAsync($"{address}/old/3");
        var seen = await Measured.Trace(traceId);
        await host.StopAsync();

        Assert.Equal("GET /old/{id}", seen.Root.Name);
        Assert.Contains("inline middleware", seen.Names);
    }

    private sealed class Startup
    {
        public void ConfigureServices(IServiceCollection services)
        {
            services.AddRouting();
            services.AddVittas(Measured.Configure);
        }

        public void Configure(IApplicationBuilder app)
        {
            app.UseRouting();
            app.Use(async (context, next) => { await Task.Delay(5); await next(context); });
            app.UseEndpoints(all => all.MapGet("/old/{id}", (string id) => id));
        }
    }

    [Fact]
    public async Task The_stack_of_an_exception_has_no_code_of_the_SDK_in_it()
    {
        await using var app = await Measured.Run(app =>
        {
            app.Use(async (context, next) =>
            {
                try
                {
                    await next(context);
                }
                catch (InvalidOperationException thrown)
                {
                    await context.Response.WriteAsync(thrown.ToString());
                }
            });
            app.MapGet("/", string () => throw new InvalidOperationException("look"));
        });
        var (answer, _) = await app.Get("/");

        Assert.DoesNotContain("VittasSdk", await answer.Content.ReadAsStringAsync());
    }
}
