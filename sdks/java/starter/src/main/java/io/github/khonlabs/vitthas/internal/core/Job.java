package io.github.khonlabs.vitthas.internal.core;

import io.opentelemetry.context.Context;
import io.opentelemetry.context.Scope;
import java.util.concurrent.CompletionStage;
import java.util.function.UnaryOperator;

/**
 * Background work that no request waits for, such as a message of a queue or a run of a schedule.
 */
public final class Job {

  private final Step step;
  private final Scope scope;

  private Job(Step step) {
    this.step = step;
    this.scope = step.activate();
  }

  /** Runs a job that nobody asked for, such as one of a schedule. */
  public static <T, E extends Throwable> T run(StepOptions options, Step.Work<T, E> work) throws E {
    return run(options, name -> null, work);
  }

  /**
   * @param headers gives the value of a header of the message that asked for the job, or nothing
   */
  public static <T, E extends Throwable> T run(
      StepOptions options, UnaryOperator<String> headers, Step.Work<T, E> work) throws E {
    Job job = begin(options, headers);
    try {
      T result = work.run();
      if (result instanceof CompletionStage<?> promise) {
        job.leave();
        promise.whenComplete((value, thrown) -> job.finish(thrown));
      } else {
        job.end(null);
      }
      return result;
    } catch (Throwable thrown) {
      job.end(thrown);
      throw thrown;
    }
  }

  /** Starts a job that work on this thread belongs to, until it ends on the same thread. */
  public static Job begin(StepOptions options, UnaryOperator<String> headers) {
    return Safely.get(() -> new Job(start(options, headers)), new Job(Step.NONE));
  }

  private static Step start(StepOptions options, UnaryOperator<String> headers) {
    Tracing tracing = Tracing.running();
    if (tracing == null) {
      return Step.NONE;
    }
    Context parent = Propagation.receiveQueued(headers);
    return Step.startEntry(tracing, options, parent);
  }

  /**
   * @param thrown why the job failed, or nothing
   */
  public void end(Throwable thrown) {
    leave();
    finish(thrown);
  }

  private void leave() {
    Safely.run(scope::close);
  }

  private void finish(Throwable thrown) {
    if (step == Step.NONE) {
      return;
    }
    Safely.run(() -> {
      Failure failure = thrown == null ? step.entry().hiddenFailure() : Failure.of(thrown);
      if (failure == null) {
        step.entry().decide(Outcome.SUCCEEDED);
        step.end();
      } else {
        step.end(failure);
        step.entry().decide(Outcome.FAILED);
      }
    });
  }
}
