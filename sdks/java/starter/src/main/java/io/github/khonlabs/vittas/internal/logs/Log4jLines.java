package io.github.khonlabs.vittas.internal.logs;

import io.github.khonlabs.vittas.internal.core.Safely;
import io.opentelemetry.api.logs.Severity;
import java.beans.PropertyChangeListener;
import java.util.Map;
import org.apache.logging.log4j.LogManager;
import org.apache.logging.log4j.core.LogEvent;
import org.apache.logging.log4j.core.LoggerContext;
import org.apache.logging.log4j.core.appender.AbstractAppender;
import org.apache.logging.log4j.core.config.LoggerConfig;
import org.apache.logging.log4j.core.config.Property;

/** Sees every line of an app that logs with Log4j. */
public final class Log4jLines extends AbstractAppender {

  private static final String NAME = "vittas";

  /** Log4j has a new object for its settings when the app loads them again. */
  private static final PropertyChangeListener AGAIN =
      change -> {
        if (LoggerContext.PROPERTY_CONFIG.equals(change.getPropertyName())) {
          Safely.run(() -> addTo((LoggerContext) change.getSource()));
        }
      };

  private Log4jLines() {
    super(NAME, null, null, true, Property.EMPTY_ARRAY);
  }

  /** Goes next to the appenders of the app, so its output stays the same. */
  public static void capture() {
    if (LogManager.getContext(false) instanceof LoggerContext context) {
      context.removePropertyChangeListener(AGAIN);
      context.addPropertyChangeListener(AGAIN);
      addTo(context);
    }
  }

  private static void addTo(LoggerContext context) {
    Log4jLines lines = new Log4jLines();
    lines.start();
    for (LoggerConfig logger : context.getConfiguration().getLoggers().values()) {
      // Lines of a logger that is not additive do not reach the root
      boolean isTop = logger.getParent() == null || !logger.isAdditive();
      if (isTop && !logger.getAppenders().containsKey(NAME)) {
        logger.addAppender(lines, null, null);
      }
    }
    context.updateLoggers();
  }

  @Override
  public void append(LogEvent event) {
    Map<String, String> values = event.getContextData().toMap();
    new LogLine(
            event.getTimeMillis(),
            severityOf(event),
            event.getMessage().getFormattedMessage(),
            event.getLoggerName(),
            values,
            event.getThrown())
        .send();
  }

  private static Severity severityOf(LogEvent event) {
    return switch (event.getLevel().getStandardLevel()) {
      case FATAL -> Severity.FATAL;
      case ERROR -> Severity.ERROR;
      case WARN -> Severity.WARN;
      case INFO -> Severity.INFO;
      case DEBUG -> Severity.DEBUG;
      default -> Severity.TRACE;
    };
  }
}
