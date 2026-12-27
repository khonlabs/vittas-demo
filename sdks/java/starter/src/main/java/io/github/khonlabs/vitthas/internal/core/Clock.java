package io.github.khonlabs.vitthas.internal.core;

import java.time.Instant;

/**
 * The clock of the machine can jump, and a step that ends before it started is not accepted. So a
 * request or job reads that clock once, and everything inside it counts from there.
 */
record Clock(long startedAt, long startedAtTick) {

  static Clock start() {
    Instant now = Instant.now();
    return new Clock(now.getEpochSecond() * 1_000_000_000 + now.getNano(), System.nanoTime());
  }

  /** Nanoseconds since 1970. */
  long now() {
    return startedAt + System.nanoTime() - startedAtTick;
  }
}
