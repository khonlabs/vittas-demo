package io.github.khonlabs.vittas.internal.logs;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.LoggerContext;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.classic.spi.LoggerContextListener;
import ch.qos.logback.classic.spi.ThrowableProxy;
import ch.qos.logback.core.UnsynchronizedAppenderBase;
import io.github.khonlabs.vittas.internal.core.Safely;
import io.opentelemetry.api.logs.Severity;
import java.util.HashMap;
import java.util.Map;
import org.slf4j.LoggerFactory;

/**
 * Sees every line of an app that logs with Logback, which is the default of Spring Boot. Threads do
 * not wait for each other here.
 */
public final class LogbackLines extends UnsynchronizedAppenderBase<ILoggingEvent> {

  private static final String NAME = "vittas";

  /** Logback forgets every appender when the app loads its settings again. */
  private static final LoggerContextListener AGAIN =
      new LoggerContextListener() {
        @Override
        public boolean isResetResistant() {
          return true;
        }

        @Override
        public void onReset(LoggerContext context) {
          Safely.run(() -> addTo(context));
        }

        @Override
        public void onStart(LoggerContext context) {}

        @Override
        public void onStop(LoggerContext context) {}

        @Override
        public void onLevelChange(Logger logger, Level level) {}
      };

  private LogbackLines() {}

  /** Goes next to the appenders of the app, so its output stays the same. */
  public static void capture() {
    if (LoggerFactory.getILoggerFactory() instanceof LoggerContext context) {
      context.removeListener(AGAIN);
      context.addListener(AGAIN);
      addTo(context);
    }
  }

  private static void addTo(LoggerContext context) {
    LogbackLines lines = new LogbackLines();
    lines.setName(NAME);
    lines.setContext(context);
    lines.start();
    for (Logger logger : context.getLoggerList()) {
      // Lines of a logger that is not additive do not reach the root
      boolean isTop = logger.getName().equals(Logger.ROOT_LOGGER_NAME) || !logger.isAdditive();
      if (isTop && logger.getAppender(NAME) == null) {
        logger.addAppender(lines);
      }
    }
  }

  @Override
  protected void append(ILoggingEvent event) {
    Map<String, Object> values = new HashMap<>(event.getMDCPropertyMap());
    if (event.getKeyValuePairs() != null) {
      event.getKeyValuePairs().forEach(pair -> values.put(pair.key, pair.value));
    }
    Throwable thrown =
        event.getThrowableProxy() instanceof ThrowableProxy proxy ? proxy.getThrowable() : null;
    new LogLine(
            event.getTimeStamp(),
            severityOf(event.getLevel()),
            event.getFormattedMessage(),
            event.getLoggerName(),
            values,
            thrown)
        .send();
  }

  private static Severity severityOf(Level level) {
    return switch (level.toInt()) {
      case Level.ERROR_INT -> Severity.ERROR;
      case Level.WARN_INT -> Severity.WARN;
      case Level.INFO_INT -> Severity.INFO;
      case Level.DEBUG_INT -> Severity.DEBUG;
      default -> Severity.TRACE;
    };
  }
}
