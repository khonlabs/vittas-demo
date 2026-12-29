package io.github.khonlabs.vittas.internal.core;

import io.opentelemetry.context.Context;
import io.opentelemetry.context.Scope;
import java.util.Collection;
import java.util.concurrent.Callable;

/**
 * What a thread works on right now. Work that it leaves to another thread takes this along, and so
 * belongs to the same step.
 */
public final class Moment {

  /**
   * A task that takes its moment along.
   *
   * @param task what the app wants to run, and may want to take back
   */
  public record Continued(Moment moment, Runnable task) implements Runnable {

    @Override
    public void run() {
      try (Scope ignored = moment.resume()) {
        task.run();
      }
    }
  }

  private final Step step;

  /** Only when the SDK decides what OpenTelemetry finds. Another one carries it by itself. */
  private final Context context;

  private Moment(Step step, Context context) {
    this.step = step;
    this.context = context;
  }

  public static Moment now() {
    Tracing tracing = Tracing.running();
    Context context = Context.current();
    return new Moment(Step.in(context), tracing != null && tracing.isOffered() ? context : null);
  }

  /** Makes the work of this thread belong to the moment, until the scope is closed. */
  public Scope resume() {
    return context == null ? step.activate() : step.contextIn(context).makeCurrent();
  }

  /** Gives back a task that belongs to nothing as it is, because the app may compare it. */
  public Runnable wrap(Runnable task) {
    if (step == Step.NONE || task == null) {
      return task;
    }
    return new Continued(this, task);
  }

  public <T> Callable<T> wrap(Callable<T> task) {
    if (step == Step.NONE || task == null) {
      return task;
    }
    return () -> {
      try (Scope ignored = resume()) {
        return task.call();
      }
    };
  }

  public <T> Collection<? extends Callable<T>> wrapAll(Collection<? extends Callable<T>> tasks) {
    return step == Step.NONE ? tasks : tasks.stream().<Callable<T>>map(this::wrap).toList();
  }
}
