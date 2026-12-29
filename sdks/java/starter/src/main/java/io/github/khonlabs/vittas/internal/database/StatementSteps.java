package io.github.khonlabs.vittas.internal.database;

import io.github.khonlabs.vittas.internal.core.Library;
import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.StepOptions;
import io.github.khonlabs.vittas.internal.spring.Proxies;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.sql.Connection;
import java.sql.Statement;

/** Stands in for a statement, and measures it whenever the app runs it. */
final class StatementSteps implements InvocationHandler {

  private final Statement statement;
  private final Connection connection;
  private final ConnectionSteps steps;

  /** The query of a prepared statement, or nothing for one that gets its query when it runs. */
  private final String prepared;

  /** The first query of those that the app wants to send together. */
  private String batch;

  private StatementSteps(
      Statement statement, Connection connection, ConnectionSteps steps, String prepared) {
    this.statement = statement;
    this.connection = connection;
    this.steps = steps;
    this.prepared = prepared;
  }

  static Statement trace(
      Statement statement, Connection connection, ConnectionSteps steps, String prepared) {
    return Safely.get(
        () ->
            (Statement)
                Proxies.standIn(
                    statement, new StatementSteps(statement, connection, steps, prepared)),
        statement);
  }

  @Override
  public Object invoke(Object standIn, Method method, Object[] arguments) throws Throwable {
    String text = arguments != null && arguments[0] instanceof String given ? given : null;
    switch (method.getName()) {
      case "equals":
        return standIn == arguments[0];
      case "getConnection":
        return connection;
      case "addBatch":
        batch = batch == null ? text : batch;
        break;
      case "clearBatch":
        batch = null;
        break;
      case "execute", "executeQuery", "executeUpdate", "executeLargeUpdate":
        return measure(method, arguments, text);
      case "executeBatch", "executeLargeBatch":
        String first = batch;
        batch = null;
        return measure(method, arguments, first);
      default:
        break;
    }
    return Proxies.call(statement, method, arguments);
  }

  private Object measure(Method method, Object[] arguments, String given) throws Throwable {
    return Library.measure(() -> describe(given), () -> Proxies.call(statement, method, arguments));
  }

  private StepOptions describe(String given) {
    // Others have values in them, so each one is different
    return given == null && prepared != null
        ? steps.databases().prepared(steps.database(), prepared)
        : steps.database().query(given == null ? "" : given);
  }
}
