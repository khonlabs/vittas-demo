package io.github.khonlabs.vittas.internal.metrics;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.concurrent.atomic.AtomicLong;
import java.util.function.DoubleSupplier;
import org.junit.jupiter.api.Test;

class ProcessMetricsTest {

  @Test
  void theShareOfTheProcessorsIsThatSinceTheLastLook() {
    AtomicLong used = new AtomicLong(700);
    AtomicLong now = new AtomicLong(5_000);
    DoubleSupplier share = ProcessMetrics.processorShare(used::get, now::get, () -> 2);

    used.addAndGet(500);
    now.addAndGet(1_000);
    assertThat(share.getAsDouble()).isEqualTo(0.25);

    now.addAndGet(1_000);
    assertThat(share.getAsDouble()).isZero();

    // The clocks of a machine are not exact
    used.addAndGet(2_010);
    now.addAndGet(1_000);
    assertThat(share.getAsDouble()).isEqualTo(1);
  }
}
