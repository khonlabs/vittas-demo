package io.github.khonlabs.vitthas.internal.core;

import io.opentelemetry.context.Context;
import io.opentelemetry.context.Scope;
import java.util.function.UnaryOperator;

/**
 * Background work that no request waits for, such as a message of a queue or a run of a schedule.
 */
public final class Job {

  private Job() {}

  /** Runs a job that nobody asked for, such as one of a schedule. */
  public static <T, E extends Throwable> T run(StepOptions options, Step.Work<T, E> work) throws E {
    return run(options, name -> null, work);
  }

  /**
   * @param headers gives the value of a header of the message that asked for the job, or nothing
   */
  public static <T, E extends Throwable> T run(
      StepOptions options, UnaryOperator<String> headers, Step.Work<T, E> work) throws E {
    Step step = Safely.get(() -> start(options, headers), Step.NONE);
    try (Scope ignored = step.activate()) {
      T result = work.run();
      Safely.run(() -> end(step));
      return result;
    } catch (Throwable thrown) {
      Safely.run(() -> fail(step, Failure.of(thrown)));
      throw thrown;
    }
  }

  private static Step start(StepOptions options, UnaryOperator<String> headers) {
    Tracing tracing = Tracing.running();
    if (tracing == null) {
      return Step.NONE;
    }
    Context parent = Propagation.receiveQueued(headers);
    return Step.startEntry(tracing, options, parent);
  }

  private static void end(Step step) {
    if (step == Step.NONE) {
      return;
    }
    Failure hidden = step.entry().hiddenFailure();
    if (hidden != null) {
      fail(step, hidden);
      return;
    }
    step.entry().decide(Outcome.SUCCEEDED);
    step.end();
  }

  private static void fail(Step step, Failure failure) {
    if (step != Step.NONE) {
      step.end(failure);
      step.entry().decide(Outcome.FAILED);
    }
  }
}
