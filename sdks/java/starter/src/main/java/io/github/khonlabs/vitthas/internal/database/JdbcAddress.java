package io.github.khonlabs.vitthas.internal.database;

import io.github.khonlabs.vitthas.internal.core.Database;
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

  /** Only the first server when there are several. A user can stand before it. */
  private static final Pattern SERVER =
      Pattern.compile("(?://|@)(?:[^/@,;?]*@)?(\\[[^]]+]|[^:/,;?\\\\\\s()]+)(?::(\\d+))?");

  private static final Pattern NAME_AFTER_SERVER = Pattern.compile("//[^/;?]+/([^/;?:]+)");
  private static final Pattern NAME_AS_PROPERTY =
      Pattern.compile("[;?&]database(?:Name)?=([^;&]+)", Pattern.CASE_INSENSITIVE);
  private static final Pattern NAME_IN_MEMORY = Pattern.compile(":mem:([^;?]+)");
  private static final Pattern SERVICE_OF_ORACLE = Pattern.compile("@[^/:]+:\\d+[:/]([^?/]+)");

  private JdbcAddress() {}

  static Database read(String address) {
    Matcher system = SYSTEM.matcher(address);
    String found = system.find() ? SYSTEMS.get(system.group(1)) : "other_sql";
    Matcher server = SERVER.matcher(address);
    boolean hasServer = server.find();
    String host = hasServer ? server.group(1) : "";
    int port = hasServer && server.group(2) != null ? Integer.parseInt(server.group(2)) : 0;
    return new Database("JDBC", found, nameIn(address), host, port);
  }

  private static String nameIn(String address) {
    for (Pattern pattern :
        new Pattern[] {NAME_AS_PROPERTY, NAME_IN_MEMORY, SERVICE_OF_ORACLE, NAME_AFTER_SERVER}) {
      Matcher name = pattern.matcher(address);
      if (name.find()) {
        return name.group(1);
      }
    }
    return "";
  }
}
