using System.Text.Json;
using KhonLabs.VittasSdk.Core;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace KhonLabs.VittasSdk.Web;

/// <summary>
/// Finds out which argument of a minimal API was not accepted. ASP.NET Core answers with an empty 400 then, and says why
/// only in a line that it logs for debugging.
/// </summary>
/// <remarks>The level is changed for this provider alone, so the logs of the app stay as they are.</remarks>
internal sealed class ArgumentLog : ILoggerProvider
{
    /// <summary>One for apps that are compiled ahead of time, and one for all others.</summary>
    private const string Category = "Microsoft.AspNetCore.Http.RequestDelegate";

    public static void ListenTo(ILoggerFactory loggers) => loggers.AddProvider(new ArgumentLog());

    /// <summary>Filters are read when a provider is added, so this has to be there before.</summary>
    public static void Allow(IServiceCollection services) =>
        services.Configure<LoggerFilterOptions>(filters =>
            filters.Rules.Add(
                new LoggerFilterRule(typeof(ArgumentLog).FullName, null, null, (_, category, _) => IsAboutArguments(category))
            )
        );

    private static bool IsAboutArguments(string? category) => category?.StartsWith(Category, StringComparison.Ordinal) == true;

    public ILogger CreateLogger(string categoryName) => new Logger(IsAboutArguments(categoryName));

    public void Dispose() { }

    private sealed class Logger(bool isAboutArguments) : ILogger
    {
        public IDisposable? BeginScope<TState>(TState state)
            where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => isAboutArguments && Place.Current is RequestTrace;

        public void Log<TState>(
            LogLevel logLevel,
            EventId eventId,
            TState state,
            Exception? exception,
            Func<TState, Exception?, string> formatter
        )
        {
            if (!IsEnabled(logLevel) || Place.Current is not RequestTrace trace)
            {
                return;
            }
            Safely.Run(() =>
            {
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
