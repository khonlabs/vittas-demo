using System.Text.Json;
using KhonLabs.VittasSdk.Core;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace KhonLabs.VittasSdk.Web;

/// <summary>
/// Finds out what ASP.NET Core only writes into its log: which argument of a minimal API was not accepted, and what a
/// service of gRPC or a page of Blazor threw. It answers all of them in a way of its own.
/// </summary>
/// <remarks>The level is changed for this provider alone, so the logs of the app stay as they are.</remarks>
internal sealed class FrameworkLog : ILoggerProvider
{
    /// <summary>One for apps that are compiled ahead of time, and one for all others.</summary>
    private const string Arguments = "Microsoft.AspNetCore.Http.RequestDelegate";

    private static readonly string[] Others =
    [
        "Grpc.AspNetCore.Server.ServerCallHandler",
        "Grpc.AspNetCore.Grpc.JsonTranscoding.ServerCallHandler",
        "Microsoft.AspNetCore.Components.Server.Circuits.CircuitHost",
    ];

    public static void ListenTo(ILoggerFactory loggers) => loggers.AddProvider(new FrameworkLog());

    /// <summary>Filters are read when a provider is added, so this has to be there before.</summary>
    public static void Allow(IServiceCollection services) =>
        services.Configure<LoggerFilterOptions>(filters =>
            filters.Rules.Add(
                new LoggerFilterRule(typeof(FrameworkLog).FullName, null, null, (_, category, _) => IsWanted(category))
            )
        );

    private static bool IsWanted(string? category) =>
        category?.StartsWith(Arguments, StringComparison.Ordinal) == true || Others.Contains(category);

    public ILogger CreateLogger(string categoryName) => new Logger(IsWanted(categoryName));

    public void Dispose() { }

    private sealed class Logger(bool isWanted) : ILogger
    {
        public IDisposable? BeginScope<TState>(TState state)
            where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => isWanted && Place.IsInside;

        public void Log<TState>(
            LogLevel logLevel,
            EventId eventId,
            TState state,
            Exception? exception,
            Func<TState, Exception?, string> formatter
        )
        {
            if (!IsEnabled(logLevel))
            {
                return;
            }
            Safely.Run(() =>
            {
                if (exception != null && eventId.Name?.StartsWith("CircuitUnhandledException", StringComparison.Ordinal) == true)
                {
                    Place.Step.Entry?.Fail(Failure.Of(exception));
                }
                if (Place.Current is not RequestTrace trace)
                {
                    return;
                }
                if (exception != null && eventId.Name == "ErrorExecutingServiceMethod")
                {
                    trace.Caught(exception);
                    return;
                }
                var values = state as IReadOnlyList<KeyValuePair<string, object?>> ?? [];
                if (Find(values, "ParameterName") is { } name)
                {
                    trace.Refuse($"{name}: {RuleOf(values, exception)}");
                }
            });
        }

        private static string RuleOf(IReadOnlyList<KeyValuePair<string, object?>> values, Exception? exception)
        {
            if (Find(values, "Source") != null)
            {
                return "Required";
            }
            var type = Find(values, "ParameterType");
            // A JSON that ends too early is no problem of the type
            return type == null || exception is JsonException { Path: null } ? "Not valid" : $"Expected {type}";
        }

        private static string? Find(IReadOnlyList<KeyValuePair<string, object?>> values, string name) =>
            values.FirstOrDefault(value => value.Key == name).Value as string;
    }
}
