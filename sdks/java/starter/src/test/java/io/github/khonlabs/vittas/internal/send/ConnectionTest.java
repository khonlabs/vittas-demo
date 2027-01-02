package io.github.khonlabs.vittas.internal.send;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

class ConnectionTest {

  private final List<String> told = new ArrayList<>();
  private final Connection connection = new Connection("http://vittas", told::add);

  @Test
  void aRefusalIsSaidOnce() {
    // Each of them is about one batch, and the next one can be fine
    for (Signal signal : List.of(Signal.LOGS, Signal.TRACES, Signal.LOGS)) {
      assertThat(connection.answered(signal, 413)).isFalse();
      assertThat(connection.isAway(signal)).isFalse();
      connection.answered(signal, 200);
    }

    assertThat(told).containsExactly("http://vittas answered HTTP 413 instead of accepting logs");
  }

  @Test
  void anAddressThatIsMissingForAllKindsOfDataIsSaidOnce() {
    for (int time = 0; time < 3; time++) {
      assertThat(connection.answered(Signal.LOGS, 404)).isTrue();
      assertThat(connection.answered(Signal.TRACES, 404)).isTrue();
    }
    connection.answered(Signal.TRACES, 200);
    connection.answered(Signal.LOGS, 200);

    assertThat(told)
        .containsExactly(
            "http://vittas answered HTTP 404 instead of accepting logs",
            "Sending data works again");
  }

  @Test
  void theEndOfALongOutageSaysHowMuchWasLost() {
    for (int time = 0; time < 3; time++) {
      connection.answered(Signal.TRACES, 0);
    }
    connection.dropped(1_200);
    connection.dropped(34);
    connection.answered(Signal.TRACES, 200);

    assertThat(told.subList(1, told.size()))
        .containsExactly(
            "More data is waiting for http://vittas than the app should keep in memory, so new data"
                + " is dropped for now",
            "Sending data works again, and 1,234 steps, lines or numbers are lost");
  }

  @Test
  void aRestartOfVittasIsNotWorthAWord() {
    connection.answered(Signal.TRACES, 503);
    connection.answered(Signal.TRACES, 0);
    connection.answered(Signal.TRACES, 200);

    assertThat(told).isEmpty();
  }
}
