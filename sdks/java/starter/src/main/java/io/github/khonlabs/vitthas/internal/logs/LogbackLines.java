package io.github.khonlabs.vitthas.internal.logs;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.LoggerContext;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.classic.spi.ThrowableProxy;
import ch.qos.logback.core.AppenderBase;
import io.opentelemetry.api.logs.Severity;
import java.util.HashMap;
import java.util.Map;
import org.slf4j.LoggerFactory;

/** Sees every line of an app that logs with Logback, which is the default of Spring Boot. */
public final class LogbackLines extends AppenderBase<ILoggingEvent> {

  private static final String NAME = "vitthas";

  private LogbackLines() {}

  /** Goes next to the appenders of the app, so its output stays the same. */
  public static void capture() {
    if (!(LoggerFactory.getILoggerFactory() instanceof LoggerContext context)) {
      return;
    }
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
