package io.github.khonlabs.vitthas.internal.core;

import io.opentelemetry.api.common.Attributes;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;
import java.util.stream.Stream;

/**
 * The request or job that steps belong to. Whether an exception in one of them is a failure depends
 * on how it ends: a service that finds nothing throws one as well, and the caller gets a 404 for
 * it.
 */
final class Entry {

  private Step root;

  /** The app said what the request is, which tells more than its URL. */
  private boolean isDescribed;

  private List<Consumer<Outcome>> waiting = new ArrayList<>();
  private List<Consumer<Outcome>> last = new ArrayList<>();
  private boolean hasEnded;

  /**
   * Exceptions that were recorded. The same one passes through several steps but is a single event.
   */
  private final List<Throwable> recorded = new ArrayList<>();

  /** What went wrong although the answer says that all is well, as in GraphQL. */
  private Failure hidden;

  synchronized boolean hasEnded() {
    return hasEnded;
  }

  synchronized void begin(Step step) {
    root = step;
  }

  synchronized boolean isDescribed() {
    return isDescribed;
  }

  synchronized void describe(String name, Attributes attributes) {
    isDescribed = true;
    root.rename(name);
    root.span().setAllAttributes(attributes);
  }

  synchronized void fail(Failure failure) {
    if (hidden == null) {
      hidden = failure;
    }
  }

  synchronized Failure hiddenFailure() {
    return hidden;
  }

  /** Does the work when it is known how the request or job ended. Says no when it already has. */
  synchronized boolean whenDecided(Consumer<Outcome> work) {
    if (!hasEnded) {
      waiting.add(work);
    }
    return !hasEnded;
  }

  /** The same, but after all the others. */
  synchronized boolean whenAllDecided(Consumer<Outcome> work) {
    if (!hasEnded) {
      last.add(work);
    }
    return !hasEnded;
  }

  /** Work that failed first goes first, so an exception is recorded in the deepest step. */
  void decide(Outcome outcome) {
    List<Consumer<Outcome>> ready;
    synchronized (this) {
      ready = Stream.concat(waiting.stream(), last.stream()).toList();
      waiting = List.of();
      last = List.of();
      hasEnded = true;
    }
    ready.forEach(work -> Safely.run(() -> work.accept(outcome)));
  }

  /** Says whether this exception is a new event, and remembers it. */
  synchronized boolean isNew(Failure failure) {
    Throwable thrown = failure.thrown();
    boolean isKnown =
        recorded.stream()
            .anyMatch(known ->
                Causes.isSame(thrown, known)
                    || failure.isElsewhere() && Causes.isAlike(thrown, known));
    if (!isKnown) {
      recorded.add(thrown);
    }
    return !isKnown;
  }
}
