package io.github.khonlabs.vittas.internal.core;

import static io.opentelemetry.api.common.AttributeKey.doubleKey;
import static io.opentelemetry.api.common.AttributeKey.longKey;
import static io.opentelemetry.api.common.AttributeKey.stringKey;

import io.opentelemetry.api.common.AttributeKey;

/**
 * Names of attributes. Those that start with `fw` are the same in every SDK of Vittas, and the
 * others follow the semantic conventions of OpenTelemetry.
 */
public final class Names {

  /** The spans, logs and metrics that the SDK makes itself. */
  public static final String SCOPE = "io.github.khonlabs.vittas";

  public static final AttributeKey<String> FRAMEWORK = stringKey("fw.name");
  public static final AttributeKey<String> LAYER = stringKey("fw.layer");
  public static final AttributeKey<String> NATIVE = stringKey("fw.native");
  public static final AttributeKey<String> MODULE = stringKey("fw.module");
  public static final AttributeKey<String> INVALID = stringKey("fw.invalid");
  public static final AttributeKey<Double> ANSWERED_MS = doubleKey("fw.answered_ms");
  public static final AttributeKey<Boolean> UNCAUGHT = AttributeKey.booleanKey("fw.uncaught");

  public static final AttributeKey<String> ERROR_TYPE = stringKey("error.type");
  public static final AttributeKey<String> EXCEPTION_TYPE = stringKey("exception.type");
  public static final AttributeKey<String> EXCEPTION_MESSAGE = stringKey("exception.message");
  public static final AttributeKey<String> EXCEPTION_STACK = stringKey("exception.stacktrace");

  public static final AttributeKey<String> METHOD = stringKey("http.request.method");
  public static final AttributeKey<Long> REQUEST_SIZE = longKey("http.request.body.size");
  public static final AttributeKey<Long> RESPONSE_SIZE = longKey("http.response.body.size");
  public static final AttributeKey<Long> STATUS = longKey("http.response.status_code");
  public static final AttributeKey<String> ROUTE = stringKey("http.route");
  public static final AttributeKey<String> SERVER = stringKey("server.address");
  public static final AttributeKey<Long> PORT = longKey("server.port");
  public static final AttributeKey<String> URL = stringKey("url.full");
  public static final AttributeKey<String> PATH = stringKey("url.path");
  public static final AttributeKey<String> SCHEME = stringKey("url.scheme");

  public static final AttributeKey<String> DATABASE = stringKey("db.namespace");
  public static final AttributeKey<String> DATABASE_SYSTEM = stringKey("db.system.name");
  public static final AttributeKey<String> OPERATION = stringKey("db.operation.name");
  public static final AttributeKey<String> QUERY = stringKey("db.query.text");

  public static final AttributeKey<String> MESSAGING_SYSTEM = stringKey("messaging.system");
  public static final AttributeKey<String> DESTINATION = stringKey("messaging.destination.name");

  public static final AttributeKey<String> GRAPHQL_TYPE = stringKey("graphql.operation.type");
  public static final AttributeKey<String> GRAPHQL_NAME = stringKey("graphql.operation.name");

  private Names() {}
}
