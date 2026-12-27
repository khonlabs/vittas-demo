package io.github.khonlabs.vitthas.internal.database;

import io.github.khonlabs.vitthas.internal.core.Database;
import io.github.khonlabs.vitthas.internal.core.Library;
import io.github.khonlabs.vitthas.internal.spring.Proxies;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.sql.Connection;
import java.sql.Statement;
import java.util.Locale;

/**
 * Stands in for a connection. Java makes a class for it that has every method of the interface, so
 * a new version of Java or of a driver changes nothing here.
 */
final class ConnectionSteps implements InvocationHandler {

  private final Connection connection;
  private final Databases databases;

  /** Asked for with the first query, because some connections are only opened by then. */
  private Database database;

  private ConnectionSteps(Connection connection, Databases databases) {
    this.connection = connection;
    this.databases = databases;
  }

  static Connection trace(Connection connection, Databases databases) {
    if (connection == null) {
      return null;
    }
    return (Connection) Proxies.standIn(connection, new ConnectionSteps(connection, databases));
  }

  @Override
  public Object invoke(Object standIn, Method method, Object[] arguments) throws Throwable {
    return switch (method.getName()) {
      case "equals" -> standIn == arguments[0];
      case "commit", "rollback" ->
          Library.measure(
              () -> database().step(method.getName().toUpperCase(Locale.ROOT)),
              () -> Proxies.call(connection, method, arguments));
      case "createStatement", "prepareStatement", "prepareCall" -> {
        Statement statement = (Statement) Proxies.call(connection, method, arguments);
        String sql = arguments != null && arguments[0] instanceof String text ? text : null;
        yield StatementSteps.trace(statement, (Connection) standIn, this, sql);
      }
      default -> Proxies.call(connection, method, arguments);
    };
  }

  Database database() {
    if (database == null) {
      database = databases.of(connection);
    }
    return database;
  }

  Databases databases() {
    return databases;
  }
}
