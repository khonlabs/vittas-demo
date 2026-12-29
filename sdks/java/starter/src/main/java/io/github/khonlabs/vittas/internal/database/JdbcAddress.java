package io.github.khonlabs.vittas.internal.database;

import io.github.khonlabs.vittas.internal.core.Database;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Reads addresses such as {@code jdbc:postgresql://localhost:5432/shop}. Every driver has a format
 * of its own, and what cannot be read is left out.
 */
final class JdbcAddress {

  private static final Map<String, String> SYSTEMS =
      Map.of(
          "db2", "ibm.db2",
          "h2", "h2database",
          "hsqldb", "hsqldb",
          "mariadb", "mariadb",
          "mysql", "mysql",
          "oracle", "oracle.db",
          "postgresql", "postgresql",
          "sqlite", "sqlite",
          "sqlserver", "microsoft.sql_server",
          "clickhouse", "clickhouse");

  /** Drivers around another one, such as {@code jdbc:aws-wrapper:postgresql:}, come before it. */
  private static final Pattern SYSTEM =
      Pattern.compile("^jdbc:(?:[\\w-]+:)*?(" + String.join("|", SYSTEMS.keySet()) + "):");

  /**
   * Only the first server when there are several. A user can stand before it, with a password that
   * has an @ in it, and the name of an instance after it.
   */
  private static final Pattern SERVER =
      Pattern.compile(
          "(?:(?<!/)//|@)(?:[^/,;?]*@)?(\\[[^]]+]|[^:/,;?\\\\\\s()]+)(?:\\\\[^:/;?]+)?(?::(\\d+))?"
              + "(?:,[^/;?]+)?");

  private static final Pattern NAME_AS_PROPERTY =
      Pattern.compile(
          "[;?&(](?:database(?:Name)?|service_name)=([^;&)]+)", Pattern.CASE_INSENSITIVE);

  /** The last part of a path, or of what stands between colons. */
  private static final Pattern NAME = Pattern.compile("(?:^|[:/\\\\])([^:/\\\\@=()]+)$");

  /** Where the properties begin. One of them can be a password. */
  private static final Pattern PROPERTIES = Pattern.compile("[;?].*$", Pattern.DOTALL);

  private JdbcAddress() {}

  static Database read(String address) {
    Matcher system = SYSTEM.matcher(address);
    boolean isKnown = system.find();
    Matcher server = SERVER.matcher(address);
    boolean hasServer = server.find();
    String host = hasServer ? server.group(1) : "";
    int port = hasServer && server.group(2) != null ? Integer.parseInt(server.group(2)) : 0;
    int end = hasServer ? server.end() : isKnown ? system.end() : address.length();
    return new Database(
        "JDBC",
        isKnown ? SYSTEMS.get(system.group(1)) : "other_sql",
        nameIn(address, end),
        host,
        port);
  }

  private static String nameIn(String address, int start) {
    Matcher property = NAME_AS_PROPERTY.matcher(address);
    if (property.find()) {
      return property.group(1);
    }
    Matcher name = NAME.matcher(PROPERTIES.matcher(address.substring(start)).replaceFirst(""));
    return name.find() ? name.group(1) : "";
  }
}
