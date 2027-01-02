package io.github.khonlabs.vittas.internal.send;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class WaitingTest {

  /** Few but long lines fill the memory as well as many short ones. */
  @Test
  void whatWaitsForTheThreadThatPacksIsLimitedByItsLength() {
    Waiting<String> waiting = new Waiting<>(String::length);
    String line = "x".repeat(1024 * 1024);

    int taken = 0;
    while (waiting.add(line, false) && taken < 1_000) {
      taken++;
    }

    assertThat(taken).isEqualTo(32);
    assertThat(waiting.add(line, true)).isTrue();
    assertThat(waiting.take()).hasSize(2);
  }
}
