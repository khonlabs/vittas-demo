package io.github.khonlabs.vittas.internal.database;

import io.github.khonlabs.vittas.internal.clean.Sql;
import io.github.khonlabs.vittas.internal.core.Database;
import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.StepOptions;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/** The databases behind a data source. Most have one, and some choose one for every request. */
final class Databases {

  /** What the SDK says about a database whose address it could not read. */
  private static final Database UNKNOWN = new Database("JDBC", "other_sql", "", "", 0);

  /** An app with more prepared queries than this makes them up as it goes. */
  private static final int ENOUGH = 1_000;

  private final Map<String, Database> known = new ConcurrentHashMap<>();
  private final Map<Prepared, StepOptions> prepared = new ConcurrentHashMap<>();
  private volatile Database latest = UNKNOWN;

  private record Prepared(Database database, String sql) {}

  /** For the time until the app gets a connection. A connection from the pool takes no time. */
  StepOptions waiting() {
    return latest.step("wait for a connection").lazy();
  }

  Database of(Connection connection) {
    latest =
        Safely.get(() -> known.computeIfAbsent(addressOf(connection), JdbcAddress::read), UNKNOWN);
    return latest;
  }

  private static String addressOf(Connection connection) {
    try {
      String address = connection.getMetaData().getURL();
      return address == null ? "" : address;
    } catch (SQLException unknown) {
      return "";
    }
  }

  /** Reading a query takes longer than some queries do, and prepared ones come again and again. */
  StepOptions prepared(Database database, String sql) {
    Prepared key = new Prepared(database, sql);
    StepOptions options = prepared.get(key);
    if (options == null) {
      options = database.query(sql);
      // A very long one is an insert of many rows, and hardly ever the same twice
      if (prepared.size() < ENOUGH && sql.length() <= Sql.MAX_LENGTH) {
        prepared.put(key, options);
      }
    }
    return options;
  }
}
