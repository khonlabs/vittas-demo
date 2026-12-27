package io.github.khonlabs.vitthas.internal.send;

import io.github.khonlabs.vitthas.internal.core.Safely;
import java.util.EnumMap;
import java.util.Map;

/**
 * Sending to one receiver. Reports when it starts to fail and when it works again, not on every
 * batch, which would bury the app's own log.
 */
final class Connection {

  /**
   * @param everything the other kinds of data cannot get through either, so there is no point in
   *     saying it three times
   */
  private record Problem(String message, boolean everything) {}

  private final String target;
  private final Map<Signal, Problem> problems = new EnumMap<>(Signal.class);

  Connection(String target) {
    this.target = target;
  }

  private Problem explain(Signal signal, int status) {
    return switch (status) {
      case 0 ->
          new Problem(
              "Cannot send data to "
                  + target
                  + ". Check that Vitthas is running and the address is right."
                  + " Your app keeps working as usual.",
              true);
      case 401, 403 ->
          new Problem(
              "The API key is wrong or has been revoked. Find the key on your project's Connect"
                  + " page.",
              true);
      default ->
          new Problem(
              target + " answered HTTP " + status + " instead of accepting " + signal.id(),
              status >= 500);
    };
  }

  synchronized boolean isFailing(Signal signal) {
    return problems.containsKey(signal) || problems.values().stream().anyMatch(Problem::everything);
  }

  /**
   * @param status that the receiver answered with, or 0 when there was no answer
   */
  synchronized void failed(Signal signal, int status) {
    boolean wasFailing = isFailing(signal);
    Problem problem = explain(signal, status);
    problems.put(signal, problem);
    if (!wasFailing) {
      Safely.warn(problem.message());
    }
  }

  synchronized void worked(Signal signal) {
    boolean wasFailing = isFailing(signal);
    problems
        .entrySet()
        .removeIf(known -> known.getKey() == signal || known.getValue().everything());
    if (wasFailing && problems.isEmpty()) {
      Safely.warn("Sending data works again");
    }
  }
}
