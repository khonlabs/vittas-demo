package io.github.khonlabs.vittas.internal.send;

import java.util.Locale;

/** The kinds of data that OpenTelemetry sends, each to its own path. */
enum Signal {
  TRACES,
  LOGS,
  METRICS;

  String id() {
    return name().toLowerCase(Locale.ROOT);
  }
}
