using System.Reflection;
using KhonLabs;
using KhonLabs.VittasSdk.Send;

namespace Tests;

/// <summary>How the settings are read, from code, from variables and from <c>.env</c>.</summary>
public sealed class SettingsTests
{
    private static Settings Of(VittasOptions? options = null, params (string Name, string Value)[] variables) =>
        new(options ?? new(), name => variables.FirstOrDefault(each => each.Name == name).Value);

    [Theory]
    [InlineData("OTEL_SERVICE_NAME=shop", "shop")]
    [InlineData("  export OTEL_SERVICE_NAME = shop  ", "shop")]
    [InlineData("OTEL_SERVICE_NAME='tea house'", "tea house")]
    [InlineData("OTEL_SERVICE_NAME=\"tea # house\" # the name", "tea # house")]
    [InlineData("OTEL_SERVICE_NAME=shop # the name", "shop")]
    [InlineData("OTEL_SERVICE_NAME=shop#1", "shop#1")]
    [InlineData("OTEL_SERVICE_NAME=", "")]
    [InlineData("OTEL_SERVICE_NAME= # not yet", "")]
    [InlineData("\ufeffOTEL_SERVICE_NAME=shop", "shop")]
    [InlineData("OTEL_SERVICE_NAME=shop\r", "shop")]
    public void Env_files_are_read_the_way_people_write_them(string line, string value)
    {
        var folder = Directory.CreateTempSubdirectory();
        var file = Path.Combine(folder.FullName, ".env");
        File.WriteAllText(file, $"{line}\nPASSWORD=hunter2\n#OTEL_LOGS_EXPORTER=none\n");

        Assert.Equal(new Dictionary<string, string> { ["OTEL_SERVICE_NAME"] = value }, DotEnv.Read(file));
        Assert.Empty(DotEnv.Read(folder.FullName));
        Assert.Empty(DotEnv.Read(file + "x"));
    }

    [Theory]
    [InlineData("http://vittas:4318")]
    [InlineData("http://vittas:4318/")]
    [InlineData("http://vittas:4318/v1/traces")]
    [InlineData(" http://vittas:4318/v1/logs/ ")]
    public void An_address_can_be_copied_with_the_path_of_one_kind_of_data(string address)
    {
        var given = Of(null, ("OTEL_EXPORTER_OTLP_ENDPOINT", address));
        Assert.Equal("http://vittas:4318/v1/traces", given.EndpointOf(Signal.Traces).ToString());
        Assert.Equal("http://vittas:4318/v1/metrics", given.EndpointOf(Signal.Metrics).ToString());
    }

    [Fact]
    public void An_address_in_code_wins_over_every_variable()
    {
        (string, string)[] variables = [("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", "http://other/own")];
        Assert.Equal("http://other/own", Of(null, variables).EndpointOf(Signal.Traces).ToString());
        Assert.Equal("https://vittas/otlp/v1/traces", Of(new() { Endpoint = "https://vittas/otlp" }, variables).EndpointOf(Signal.Traces).ToString());
        Assert.Equal("http://localhost:4318/v1/logs", Of().EndpointOf(Signal.Logs).ToString());
    }

    [Theory]
    [InlineData("vittas:4318"), InlineData("http://"), InlineData("ftp://vittas"), InlineData("http://vittas:80a"), InlineData("http://vittas:0")]
    public void An_address_that_cannot_work_is_refused_at_the_start(string address) =>
        Assert.Contains("is not an address", Assert.Throws<FormatException>(() => Of(new() { Endpoint = address }).EndpointOf(Signal.Traces)).Message);

    [Fact]
    public void The_key_is_found_whichever_variable_has_it()
    {
        Assert.Equal("key+1", Of(null, ("OTEL_EXPORTER_OTLP_HEADERS", "a=b, X-Vittas-Key = key%2B1 ")).ApiKey);
        Assert.Equal("key", Of(null, ("OTEL_EXPORTER_OTLP_HEADERS", "a=b"), ("OTEL_EXPORTER_OTLP_TRACES_HEADERS", "x-vittas-key=key")).ApiKey);
        Assert.Equal("own", Of(new() { ApiKey = "own\n" }, ("OTEL_EXPORTER_OTLP_HEADERS", "x-vittas-key=key")).ApiKey);
        Assert.Equal("", Of().ApiKey);
    }

    [Theory]
    [InlineData("two words"), InlineData("ke\ny"), InlineData("กุญแจ")]
    public void A_key_that_no_header_can_carry_is_refused_without_showing_it(string key)
    {
        var refused = Assert.Throws<FormatException>(() => Of(new() { ApiKey = key }));
        Assert.Contains("Copy it again", refused.Message);
        Assert.DoesNotContain(key, refused.Message);
    }

    [Fact]
    public void Logs_and_metrics_can_be_turned_off()
    {
        Assert.True(Of().SendsLogs && Of().SendsMetrics && !Of().IsDisabled);
        var off = Of(null, ("OTEL_LOGS_EXPORTER", "None"), ("OTEL_METRICS_EXPORTER", "none"), ("OTEL_SDK_DISABLED", "TRUE"));
        Assert.True(!off.SendsLogs && !off.SendsMetrics && off.IsDisabled);
        Assert.False(Of(new() { Logs = false }).SendsLogs);
    }

    [Fact]
    public void The_app_describes_itself()
    {
        var app = AppResource.Describe(
            "aspnet",
            Of(null, ("OTEL_RESOURCE_ATTRIBUTES", "team=shop,service.version=9"), ("OTEL_SERVICE_NAME", "orders"), ("SOURCE_COMMIT", "0123456789abcdef")),
            "Shop.Api",
            "Production"
        ).ToDictionary(pair => pair.Key, pair => pair.Value);

        Assert.Equal("orders", app["service.name"]);
        Assert.Equal("9", app["service.version"]);
        Assert.Equal("shop", app["team"]);
        Assert.Equal("production", app["deployment.environment.name"]);
        Assert.Equal("dotnet", app["process.runtime.name"]);
        Assert.Equal("aspnet", app["fw.name"]);
    }

    [Fact]
    public void A_deploy_is_known_by_its_commit_or_by_its_libraries()
    {
        var app = typeof(SettingsTests).Assembly;
        Assert.Equal("0123456", DeployedVersion.Find(Of(null, ("SOURCE_COMMIT", "0123456789abcdef")), "production", app));
        var build = DeployedVersion.Find(Of(null, ("SOURCE_COMMIT", "HEAD")), "production", Assembly.Load("xunit.v3.assert"));
        Assert.Matches("^(?:build )?[0-9a-f]{7}$", build);

        var folder = Directory.CreateTempSubdirectory().FullName;
        var library = typeof(Settings).Assembly.Location;
        File.Copy(library, Path.Combine(folder, "a.dll"));
        var first = DeployedVersion.HashOf(folder);
        File.SetLastWriteTimeUtc(Path.Combine(folder, "a.dll"), DateTime.UtcNow.AddDays(-9));
        Assert.Equal(first, DeployedVersion.HashOf(folder));
        File.Copy(app.Location, Path.Combine(folder, "a.dll"), true);
        Assert.NotEqual(first, DeployedVersion.HashOf(folder));
    }
}
