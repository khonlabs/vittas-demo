package io.github.khonlabs.vittas.internal.send;

import io.github.khonlabs.vittas.internal.core.Safely;
import java.util.EnumMap;
import java.util.Map;

/**
 * What is known about one receiver. Reports when it starts to fail and when it works again, not on
 * every batch, which would bury the app's own log.
 */
final class Connection {

  /** Some proxies, such as Traefik, answer this while the service behind them restarts. */
  private static final int NOT_FOUND = 404;

  private static final int TOO_MANY_REQUESTS = 429;

  /**
   * A mistake of Vittas, which it would make again with the same data. The numbers after it are
   * about proxies and restarts.
   */
  private static final int INTERNAL_ERROR = 500;

  /** Within the seconds that a restart of Vittas takes. Nobody has to know about those. */
  private static final int MINOR_FAILURES = 2;

  /**
   * @param everything the other kinds of data cannot get through either, so there is no point in
   *     saying it three times
   * @param passing the same data may get through later
   */
  private record Problem(String message, boolean everything, boolean passing) {}

  private final String target;

  /** What people have been told about. */
  private final Map<Signal, Problem> problems = new EnumMap<>(Signal.class);

  private final Map<Signal, Integer> failures = new EnumMap<>(Signal.class);
  private boolean isDropping;

  Connection(String target) {
    this.target = target;
  }

  private Problem explain(Signal signal, int status) {
    if (status == 0) {
      return new Problem(
          "Cannot send data to "
              + target
              + ". Check that Vittas is running and the address is right."
              + " Your app keeps working as usual.",
          true,
          true);
    }
    if (status == 401 || status == 403) {
      return new Problem(
          "The API key is wrong or has been revoked. Find the key on your project's Connect"
              + " page.",
          true,
          false);
    }
    if (status == TOO_MANY_REQUESTS || status > INTERNAL_ERROR) {
      return new Problem(
          "Vittas at "
              + target
              + " is busy or restarting. The data is kept and sent again until it gets through."
              + " Your app keeps working as usual.",
          true,
          true);
    }
    return new Problem(
        target + " answered HTTP " + status + " instead of accepting " + signal.id(),
        status == INTERNAL_ERROR,
        status == NOT_FOUND);
  }

  /** The last try did not get through, so the app should not wait for the next one when it ends. */
  synchronized boolean isAway(Signal signal) {
    return failures.containsKey(signal) || isKnown(signal);
  }

  private boolean isKnown(Signal signal) {
    return problems.containsKey(signal) || problems.values().stream().anyMatch(Problem::everything);
  }

  /**
   * Takes what the receiver answered, and says whether the same data is worth sending again.
   *
   * @param status 0 when there was no answer
   */
  synchronized boolean answered(Signal signal, int status) {
    if (status >= 200 && status < 300) {
      worked(signal);
      return false;
    }
    Problem problem = explain(signal, status);
    int count = failures.merge(signal, 1, Integer::sum);
    if (!problem.passing() || count > MINOR_FAILURES) {
      boolean isNew = !isKnown(signal);
      problems.put(signal, problem);
      if (isNew) {
        Safely.warn(problem.message());
      }
    }
    return problem.passing();
  }

  private void worked(Signal signal) {
    boolean wasKnown = isKnown(signal);
    failures.remove(signal);
    problems
        .entrySet()
        .removeIf(known -> known.getKey() == signal || known.getValue().everything());
    if (wasKnown && problems.isEmpty()) {
      isDropping = false;
      Safely.warn("Sending data works again");
    }
  }

  synchronized void dropped() {
    if (!isDropping) {
      isDropping = true;
      Safely.warn(
          "More data is waiting for "
              + target
              + " than the app should keep in memory, so new data is dropped for now");
    }
  }
}
