using System.Collections;
using KhonLabs.VittasSdk.Clean;
using KhonLabs.VittasSdk.Core;
using KhonLabs.VittasSdk.Send;
using Microsoft.Extensions.Logging;

namespace KhonLabs.VittasSdk.Logs;

/// <summary>Gets every line that the app logs, with the levels that the app has set.</summary>
[ProviderAlias("Vittas")]
internal sealed class LogProvider : ILoggerProvider
{
    /// <summary>
    /// What these say is in the steps already, and more exactly. The queries of EF Core can even have values in them.
    /// </summary>
    private static bool IsKnownAnyway(string category) =>
        category is "Microsoft.AspNetCore.Hosting.Diagnostics" or "Microsoft.EntityFrameworkCore.Database.Command";

    /// <summary>While <see cref="LogsBeside"/> has a line on this thread, which it sends itself.</summary>
    [ThreadStatic]
    public static bool IsPassedOn;

    public ILogger CreateLogger(string categoryName) =>
        new Logger(
            categoryName,
            IsKnownAnyway(categoryName) ? LogLevel.None
                : categoryName.StartsWith("System.Net.Http.HttpClient.", StringComparison.Ordinal) ? LogLevel.Warning
                : LogLevel.Trace
        );

    public void Dispose() { }

    /// <param name="least">The lowest level that is worth sending.</param>
    private sealed class Logger(string category, LogLevel least) : ILogger
    {
        /// <summary>Where the template of a line is kept, next to its values.</summary>
        private const string Template = "{OriginalFormat}";

        public IDisposable? BeginScope<TState>(TState state)
            where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) =>
            logLevel >= least && logLevel != LogLevel.None && least != LogLevel.None && Sdk.Running != null;

        public void Log<TState>(
            LogLevel logLevel,
            EventId eventId,
            TState state,
            Exception? exception,
            Func<TState, Exception?, string> formatter
        )
        {
            if (IsPassedOn || !IsEnabled(logLevel) || Sdk.Running is not { } sending)
            {
                return;
            }
            string text;
            try
            {
                text = formatter(state, exception);
            }
            catch (Exception)
            {
                // The template does not fit, or a value has no text. The other loggers tell the app about that mistake
                return;
            }
            Safely.Run(() =>
            {
                if (string.IsNullOrWhiteSpace(text) && exception == null)
                {
                    return;
                }
                var step = Place.Step;
                step.Keep();
                sending.Pipeline.Add(
                    Signal.Logs,
                    new LogLine(
                        category,
                        Clock.NanosecondsOf(DateTime.UtcNow),
                        logLevel,
                        // Many lines wait while the receiver is gone, and the rest of a very long one is not sent anyway
                        Secrets.Cut(text ?? "", 2 * Message.MaxLength),
                        ValuesIn(state),
                        exception == null ? null : Failure.Describe(exception),
                        step.Entry?.TraceId ?? default,
                        step.Id
                    )
                );
            });
        }

        /// <summary>
        /// Reads them now, because the app can change an object right after it has logged it.
        /// </summary>
        private static List<KeyValuePair<string, object>> ValuesIn(object? state)
        {
            var values = new List<KeyValuePair<string, object>>();
            if (state is not IReadOnlyList<KeyValuePair<string, object?>> pairs)
            {
                return values;
            }
            foreach (var (name, value) in pairs)
            {
                if (name != Template && value != null && Read(value) is { } read)
                {
                    values.Add(new(name, read));
                }
            }
            return values;
        }

        private static object? Read(object value) =>
            value switch
            {
                bool or sbyte or byte or short or ushort or int or uint or long or float or double => value,
                string text => Secrets.Cut(text, 2 * LogLine.MaxValueLength),
                // Going through any other one can run a query, or can only be done once. The text of the line has it
                ICollection or IEnumerable<KeyValuePair<string, object?>> =>
                    Secrets.Cut(string.Join(", ", Texts((IEnumerable)value)), 2 * LogLine.MaxValueLength),
                IEnumerable => null,
                _ => Secrets.Cut(Otlp.TextOf(value), 2 * LogLine.MaxValueLength),
            };

        private static IEnumerable<string> Texts(IEnumerable all)
        {
            // As many as the console shows would be all of them, which can be an endless list
            var count = 0;
            foreach (var one in all)
            {
                if (count++ == 100)
                {
                    yield break;
                }
                yield return Otlp.TextOf(one);
            }
        }
    }
}
