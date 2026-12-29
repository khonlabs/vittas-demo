using KhonLabs.VittasSdk.Services;
using KhonLabs.VittasSdk.Web;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace KhonLabs.VittasSdk.Logs;

/// <summary>
/// Reads the log beside a library that writes it in place of ASP.NET Core. Serilog does, and by default it ignores every
/// other provider, so nothing would reach Vittas.
/// </summary>
/// <remarks>The library decides which levels count, because the settings of ASP.NET Core do not hold for it.</remarks>
internal sealed class LogsBeside(ILoggerFactory library) : ILoggerFactory
{
    private readonly FrameworkLog arguments = new();
    private readonly LogProvider lines = new();

    /// <summary>Not before the settings are read.</summary>
    public bool SendsLines { get; set; }

    /// <summary>Does nothing for the log of ASP.NET Core itself, which takes any provider.</summary>
    public static void Join(IServiceCollection services)
    {
        var current = services.LastOrDefault(service => service.ServiceType == typeof(ILoggerFactory) && !service.IsKeyedService);
        if (current == null || current.ImplementationType == typeof(LoggerFactory))
        {
            return;
        }
        Around.Replace(services, current, library => new LogsBeside((ILoggerFactory)library));
    }

    public ILogger CreateLogger(string categoryName) =>
        new Logger(this, library.CreateLogger(categoryName), arguments.CreateLogger(categoryName), lines.CreateLogger(categoryName));

    public void AddProvider(ILoggerProvider provider) => library.AddProvider(provider);

    /// <summary>The library belongs to the container, which disposes it.</summary>
    public void Dispose() { }

    private sealed class Logger(LogsBeside all, ILogger library, ILogger arguments, ILogger lines) : ILogger
    {
        public IDisposable? BeginScope<TState>(TState state)
            where TState : notnull => library.BeginScope(state);

        public bool IsEnabled(LogLevel logLevel) => library.IsEnabled(logLevel) || arguments.IsEnabled(logLevel);

        public void Log<TState>(
            LogLevel logLevel,
            EventId eventId,
            TState state,
            Exception? exception,
            Func<TState, Exception?, string> formatter
        )
        {
            arguments.Log(logLevel, eventId, state, exception, formatter);
            if (!library.IsEnabled(logLevel))
            {
                return;
            }
            // It may pass the line on to the other providers after all, but as a text that it has changed
            LogProvider.IsPassedOn = true;
            try
            {
                library.Log(logLevel, eventId, state, exception, formatter);
            }
            finally
            {
                LogProvider.IsPassedOn = false;
            }
            if (all.SendsLines)
            {
                lines.Log(logLevel, eventId, state, exception, formatter);
            }
        }
    }
}
