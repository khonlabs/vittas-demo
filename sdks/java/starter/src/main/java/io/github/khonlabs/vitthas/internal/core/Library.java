package io.github.khonlabs.vitthas.internal.core;

import java.util.function.Supplier;

/**
 * Measures what a library does outside of the app, such as a query or a request to another service.
 */
public final class Library {

  private Library() {}

  /**
   * Says no in an app with its own OpenTelemetry, which has a way to measure its libraries too. One
   * library can work through another one, and then only the outer one counts.
   */
  public static boolean isMeasured() {
    if (!Step.isInside() || !Tracing.running().ownsSpans()) {
      return false;
    }
    Layer around = Step.current().layer();
    return around != Layer.DB && around != Layer.EXTERNAL;
  }

  /**
   * Starts a step for one call, or gives {@link Step#NONE} when it is not measured.
   *
   * @param options only asked for when needed, because reading a query takes time
   */
  public static Step start(Supplier<StepOptions> options) {
    return Safely.get(() -> isMeasured() ? Step.start(options.get()) : Step.NONE, Step.NONE);
  }

  /** Measures one call from its start to its end. */
  public static <T, E extends Throwable> T measure(
      Supplier<StepOptions> options, Step.Work<T, E> work) throws E {
    Step step = start(options);
    return step == Step.NONE ? work.run() : step.run(work, Failure::of);
  }
}
