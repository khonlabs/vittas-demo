using System.Diagnostics;
using System.Net;
using Tests.Harness;

namespace Tests;

/// <summary>How an app starts and ends, each in a process of its own.</summary>
public sealed class StartTests : IAsyncLifetime
{
    private FakeVittas vittas = null!;

    public async ValueTask InitializeAsync() => vittas = await FakeVittas.Start();

    public ValueTask DisposeAsync() => vittas.DisposeAsync();

    private async Task<StartedApp> Run(IEnumerable<(string, string)> variables, params (string, string)[] files)
    {
        var app = StartedApp.Start("web", variables, files);
        using var client = await app.Client();
        Assert.Equal("hello", await client.GetStringAsync("/"));
        return app;
    }

    [Fact]
    public async Task Variables_are_all_that_an_app_needs()
    {
        await using var app = await Run(StartedApp.Variables(vittas));
        await app.Stop();

        Assert.Equal("GET /", Assert.Single(vittas.Spans, span => span.Layer() == "request").Name);
        Assert.Equal(("Started", "production"), (vittas.Resource["service.name"], vittas.Resource["deployment.environment.name"]));
        Assert.NotEmpty(vittas.Lines);
        Assert.NotEmpty(vittas.Metrics);
        Assert.Empty(app.Warnings);
    }

    [Fact]
    public async Task The_variables_can_be_in_a_file_of_the_app()
    {
        await using var app = await Run(
            [],
            (".env", $"# made by Vittas\nOTEL_EXPORTER_OTLP_ENDPOINT={vittas.Address}\nOTEL_EXPORTER_OTLP_HEADERS=\"x-vittas-key={FakeVittas.Key}\"\nOTEL_SERVICE_NAME=tea house\n")
        );
        await app.Stop();

        Assert.Contains(vittas.Spans, span => span.Name == "GET /");
        Assert.Equal("tea house", vittas.Resource["service.name"]);
    }

    [Fact]
    public async Task The_settings_can_be_in_the_configuration_and_win_over_variables()
    {
        await using var app = await Run(
            [("OTEL_SERVICE_NAME", "other"), ("Vittas__ApiKey", FakeVittas.Key)],
            ("appsettings.json", $$"""{ "Vittas": { "Endpoint": "{{vittas.Address}}", "Service": "shop", "Metrics": false, "Logs": false } }""")
        );
        await app.Stop();

        Assert.Contains(vittas.Spans, span => span.Name == "GET /");
        Assert.Equal("shop", vittas.Resource["service.name"]);
        Assert.Empty(vittas.Lines);
        Assert.Empty(vittas.Metrics);
    }

    [Fact]
    public async Task Without_a_key_the_app_works_and_says_it_once()
    {
        await using var app = await Run([("OTEL_EXPORTER_OTLP_ENDPOINT", vittas.Address)]);
        await app.Stop();

        Assert.Contains("No API key is set", Assert.Single(app.Warnings));
        Assert.Empty(vittas.Requests);
    }

    [Fact]
    public async Task An_app_that_turned_it_off_works_and_hears_nothing()
    {
        await using var app = await Run([.. StartedApp.Variables(vittas), ("OTEL_SDK_DISABLED", "true")]);
        await app.Stop();

        Assert.Empty(app.Warnings);
        Assert.Empty(vittas.Requests);
    }

    [Theory]
    [InlineData("OTEL_EXPORTER_OTLP_ENDPOINT", "not an address")]
    [InlineData("OTEL_EXPORTER_OTLP_HEADERS", "x-vittas-key=vt_\u0e01")]
    [InlineData("Vittas__Logs", "perhaps")]
    public async Task A_wrong_setting_costs_the_data_but_not_the_app(string name, string value)
    {
        await using var app = await Run([.. StartedApp.Variables(vittas), (name, value)]);
        await app.Stop();

        Assert.Contains("Could not start. Your app keeps running", Assert.Single(app.Warnings));
        Assert.Empty(vittas.Requests);
    }

    [Fact]
    public async Task A_crash_is_sent_before_the_process_ends()
    {
        await using var app = await Run(StartedApp.Variables(vittas));
        using var client = await app.Client();
        await client.GetStringAsync("/crash");

        Assert.Equal(134, await app.Exit());
        var crash = Assert.Single(vittas.Spans, span => span.Get("fw.uncaught") is true);
        Assert.Equal("thread broke", crash.Status.Message);
        Assert.Contains("InvalidOperationException: thread broke", app.Told);
    }

    [Fact]
    public async Task A_background_service_that_stops_the_app_says_why()
    {
        await using var app = StartedApp.Start("broken service", StartedApp.Variables(vittas));
        await app.Exit();

        var failed = Assert.Single(vittas.Spans, span => span.Get("fw.uncaught") is true);
        Assert.Equal(("Background service", "the mail server is gone"), (failed.Name, failed.Status.Message));
    }

    [Theory]
    [InlineData("broken start", 134)]
    [InlineData("broken start that the app catches", 0)]
    public async Task An_app_that_cannot_start_says_why_once(string kind, int exitCode)
    {
        await using var app = StartedApp.Start(kind, StartedApp.Variables(vittas));

        Assert.Equal(exitCode, await app.Exit());
        var failed = Assert.Single(vittas.Spans, span => span.Get("fw.uncaught") is true);
        Assert.Equal(("App startup", "there is no mailbox"), (failed.Name, failed.Status.Message));
    }

    [Fact]
    public async Task An_app_that_ends_itself_keeps_its_exit_code_and_sends_what_it_has()
    {
        await using var app = await Run(StartedApp.Variables(vittas));
        using var client = await app.Client();
        await Assert.ThrowsAnyAsync<HttpRequestException>(() => client.GetStringAsync("/exit"));

        Assert.Equal(3, await app.Exit());
        Assert.Contains(vittas.Spans, span => span.Name == "GET /");
    }

    [Fact]
    public async Task A_metric_of_the_app_that_hangs_does_not_keep_it_from_ending()
    {
        await using var app = await Run(StartedApp.Variables(vittas));
        using var client = await app.Client();
        await client.GetStringAsync("/stuck");

        Assert.InRange(await app.Stop(), TimeSpan.Zero, TimeSpan.FromSeconds(6));
        Assert.Contains(vittas.Spans, span => span.Name == "last work");
    }

    [Fact]
    public async Task An_app_with_the_host_from_before_dotnet_6_is_measured()
    {
        await using var app = StartedApp.Start("old", StartedApp.Variables(vittas));
        using var client = await app.Client();
        Assert.Equal("hello", await client.GetStringAsync("/"));
        await app.Stop();

        Assert.Contains(vittas.Spans, span => span.Name == "GET");
        Assert.Contains(vittas.Spans, span => span.Layer() == "middleware");
        Assert.Empty(app.Warnings);
    }

    [Fact]
    public async Task An_app_that_ends_while_Vittas_hangs_waits_only_once()
    {
        await using var app = await Run(StartedApp.Variables(vittas));
        using var client = await app.Client();
        vittas.Answer = _ => { Thread.Sleep(TimeSpan.FromSeconds(10)); return 200; };
        await client.GetStringAsync("/");

        Assert.InRange(await app.Stop(), TimeSpan.Zero, TimeSpan.FromSeconds(3.5));
    }

    [Fact]
    public async Task A_process_with_two_apps_goes_on_measuring_when_one_of_them_ends()
    {
        await using var app = StartedApp.Start("two", StartedApp.Variables(vittas));
        await Task.Delay(100);
        var since = Stopwatch.StartNew();
        string[] addresses;
        while ((addresses = [.. app.Told.Split('\n').Where(line => line.Contains("listening on: ")).Select(line => line.Split("on: ")[1].Trim())]).Length < 2)
        {
            Assert.True(since.Elapsed < TimeSpan.FromSeconds(20), app.Told);
            await Task.Delay(50);
        }
        using var client = new HttpClient();
        Assert.Equal("hello", await client.GetStringAsync(addresses[1]));
        await app.Stop();

        Assert.Single(vittas.Spans, span => span.Name == "GET /");
    }

    [Fact]
    public async Task An_app_without_a_web_server_sends_its_jobs()
    {
        await using var app = StartedApp.Start("worker", StartedApp.Variables(vittas));

        Assert.Equal(0, await app.Exit());
        Assert.Contains(vittas.Spans, span => span.Name == "send mail" && span.Layer() == "job");
        Assert.Empty(app.Warnings);
    }

    [Fact]
    public async Task An_app_ends_at_once_when_Vittas_is_away()
    {
        var variables = StartedApp.Variables(vittas);
        await vittas.DisposeAsync();
        await using var app = await Run(variables);

        Assert.InRange(await app.Stop(), TimeSpan.Zero, TimeSpan.FromSeconds(1.5));
        Assert.Empty(app.Warnings);
    }

    [Fact]
    public async Task An_app_ends_after_two_seconds_when_Vittas_does_not_answer()
    {
        vittas.Answer = _ => { Thread.Sleep(TimeSpan.FromSeconds(8)); return 200; };
        await using var app = await Run(StartedApp.Variables(vittas));

        // Stopping the host and leaving the process each wait once
        Assert.InRange(await app.Stop(), TimeSpan.Zero, TimeSpan.FromSeconds(5));
    }
}
