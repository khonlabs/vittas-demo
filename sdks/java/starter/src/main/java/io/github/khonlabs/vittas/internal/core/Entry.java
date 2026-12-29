package io.github.khonlabs.vittas.internal.core;

import static java.util.Comparator.comparing;

import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.TraceFlags;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * The request or job that steps belong to. Whether an exception in one of them is a failure depends
 * on how it ends: a service that finds nothing throws one as well, and the caller gets a 404 for
 * it.
 */
final class Entry {

  /**
   * An app that goes on after so many failures, such as an import that skips broken lines, has
   * dealt with the first ones. Without a limit, a job that runs for days would keep all of them in
   * memory.
   */
  private static final int MAX_FAILURES = 100;

  /** A step that failed before the request or job around it has ended. */
  private record FailedStep(Step step, Failure failure) {

    void decide(Outcome outcome) {
      step.decide(failure, outcome);
    }

    boolean isElsewhere() {
      return failure.isElsewhere();
    }
  }

  private Step root;

  /** Whether the caller records the trace. Without a caller it starts here, and is recorded. */
  private final TraceFlags flags;

  /** The app said what the request is, which tells more than its URL. */
  private boolean isDescribed;

  private boolean hasEnded;

  /** Steps that the app may forget to end, such as a request whose answer it never closes. */
  private final Set<Step> open = new HashSet<>();

  /** The latest failures. */
  private final Deque<FailedStep> waiting = new ArrayDeque<>();

  /**
   * The latest exceptions that were recorded. The same one passes through several steps but is a
   * single event.
   */
  private final Deque<Throwable> recorded = new ArrayDeque<>();

  /** What went wrong although the answer says that all is well, as in GraphQL. */
  private Failure hidden;

  /**
   * @param caller the span that asked for it, which can be an invalid one
   */
  Entry(Span caller) {
    this.flags =
        caller.getSpanContext().isValid()
            ? caller.getSpanContext().getTraceFlags()
            : TraceFlags.getSampled();
  }

  TraceFlags flags() {
    return flags;
  }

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

  /** Ends the step together with the request or job, unless it ends before. */
  synchronized void watch(Step step) {
    if (!hasEnded) {
      open.add(step);
    }
  }

  synchronized void forget(Step step) {
    open.remove(step);
  }

  /** Decides about a failure when it is known how the request or job ended. */
  void decideLater(Step step, Failure failure) {
    FailedStep ready = new FailedStep(step, failure);
    Outcome outcome = Outcome.UNKNOWN;
    synchronized (this) {
      if (!hasEnded) {
        waiting.add(ready);
        if (waiting.size() <= MAX_FAILURES) {
          return;
        }
        ready = waiting.remove();
        outcome = Outcome.SUCCEEDED;
      }
    }
    ready.decide(outcome);
  }

  /**
   * Work that failed first goes first, so an exception is recorded in the deepest step. Those of
   * other threads go last.
   */
  void decide(Outcome outcome) {
    List<Step> unfinished;
    List<FailedStep> failed;
    synchronized (this) {
      unfinished = List.copyOf(open);
      failed = waiting.stream().sorted(comparing(FailedStep::isElsewhere)).toList();
      open.clear();
      waiting.clear();
      hasEnded = true;
    }
    unfinished.forEach(Step::end);
    failed.forEach(step -> Safely.run(() -> step.decide(outcome)));
  }

  /** Says whether this exception is a new event, and remembers it. */
  synchronized boolean isNew(Failure failure) {
    // Too many others came after it
    if (!hasEnded) {
      return false;
    }
    Throwable thrown = failure.thrown();
    boolean isKnown =
        recorded.stream()
            .anyMatch(known ->
                Causes.isSame(thrown, known)
                    || failure.isElsewhere() && Causes.isAlike(thrown, known));
    if (!isKnown) {
      recorded.add(thrown);
      if (recorded.size() > MAX_FAILURES) {
        recorded.remove();
      }
    }
    return !isKnown;
  }
}
