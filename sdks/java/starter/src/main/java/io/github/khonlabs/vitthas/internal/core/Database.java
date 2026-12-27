package io.github.khonlabs.vitthas.internal.core;

import io.github.khonlabs.vitthas.internal.clean.Sql;
import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.common.AttributesBuilder;

/**
 * A database that the app talks to.
 *
 * @param client the library that talks to it, such as {@code JDBC}
 * @param system such as {@code postgresql}
 * @param name of the database, or empty
 * @param host or empty when it is not a server
 * @param port or 0 when it is not known
 */
public record Database(String client, String system, String name, String host, int port) {

  /** One round trip, such as {@code COMMIT}. */
  public StepOptions step(String operation) {
    AttributesBuilder attributes = Attributes.builder().put(Names.DATABASE_SYSTEM, system);
    if (!name.isEmpty()) {
      attributes.put(Names.DATABASE, name);
    }
    if (!host.isEmpty()) {
      attributes.put(Names.SERVER, host);
    }
    if (port > 0) {
      attributes.put(Names.PORT, port);
    }
    return StepOptions.of(operation, Layer.DB, client).with(attributes.build());
  }

  /** A query, without the values in it. */
  public StepOptions query(String sql) {
    String text = Sql.clean(sql, system);
    return step(Sql.summaryOf(text)).with(Attributes.of(Names.QUERY, text));
  }
}
