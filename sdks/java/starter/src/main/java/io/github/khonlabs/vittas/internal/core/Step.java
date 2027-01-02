package io.github.khonlabs.vittas.internal.core;

import io.opentelemetry.api.common.AttributeKey;
import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.trace.Span;
import io.opentelemetry.context.Context;
import io.opentelemetry.context.Scope;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;

/** One part of a request or job. */
public final class Step {

  /** Work outside of a request or job is not measured, and has this step. */
  public static final Step NONE =
      new Step(StepOptions.of("", Layer.PROVIDER, ""), null, null, null, Clock.start());

  /**
   * Work that ends faster than this and calls nothing else does not help explain a slow request.
   */
  private static final long NOTABLE = TimeUnit.MILLISECONDS.toNanos(1);

  /**
   * Work that starts itself again and again, such as polling, puts every round inside the one
   * before it. Without an end, the first request that started it would keep every round in memory
   * for as long as the app runs.
   */
  private static final int MAX_DEPTH = 100;

  private StepOptions options;
  private final Step around;
  private final Entry entry;
  private final int depth;
  private final Clock clock;
  private final long startedAt;

  /** What it goes under: a step, a span that the app made around it, or one of another service. */
  private final Span parent;

  /** Stands for this step wherever OpenTelemetry looks for the current span. */
  final StepSpan asSpan = new StepSpan(this);

  private Span span;

  /** Something ran inside it, although that may have been too short to be sent. */
  private boolean isUsed;

  private boolean isKept;
  private boolean hasEnded;
  private long endedAt;

  /** It failed, and nobody knows yet what the caller got for it. */
  private boolean isUndecided;

  /** What the app said about it with {@code Vittas.recordError}. */
  private Failure reported;

  private Step(StepOptions options, Step around, Entry entry, Span parent, Clock clock) {
    this.options = options;
    this.around = around;
    this.entry = entry;
    this.parent = parent;
    this.clock = clock;
    this.depth = around == null ? 0 : around.depth + 1;
    this.startedAt = clock.now();
  }

  /** Starts a step inside the request or job of this thread. */
  public static Step start(StepOptions options) {
    return Safely.get(() -> startIn(Context.current(), options), NONE);
  }

  /** Starts a step inside the request or job of a context. */
  public static Step start(Context context, StepOptions options) {
    return Safely.get(() -> startIn(context, options), NONE);
  }

  private static Step startIn(Context context, StepOptions options) {
    Step around = StepContext.stepIn(context);
    if (around == null || around.depth == MAX_DEPTH) {
      return NONE;
    }
    Span app = around.appSpanIn(context);
    Span parent = app == null ? around.asSpan : app;
    Step step = new Step(options, around, around.entry, parent, around.clock);
    around.use();
    if (!options.isLazy()) {
      step.keep();
    }
    return step;
  }

  private synchronized void use() {
    isUsed = true;
  }

  /**
   * Starts a request or job. They are always sent, and can go on with the trace of another service.
   */
  static Step startEntry(StepOptions options, Span parent) {
    Step step = new Step(options, null, new Entry(parent), parent, Clock.start());
    step.entry.begin(step);
    step.isKept = true;
    return step;
  }

  /** Measures work that runs on this thread from its start to its end. */
  public static <T, E extends Throwable> T measure(StepOptions options, Work<T, E> work) throws E {
    return start(options).run(work, Failure::of);
  }

  /**
   * Runs the work of this step on this thread, and ends it.
   *
   * @param judge says what an exception of the work means
   */
  public <T, E extends Throwable> T run(Work<T, E> work, Function<Throwable, Failure> judge)
      throws E {
    try (Scope ignored = activate()) {
      T result = work.run();
      endWith(result, judge);
      return result;
    } catch (Throwable thrown) {
      end(judge.apply(thrown));
      throw thrown;
    }
  }

  /** Work of the app, which may throw what it wants. */
  @FunctionalInterface
  public interface Work<T, E extends Throwable> {
    T run() throws E;
  }

  /** The span that the app itself put around the work of a context inside this step, or nothing. */
  Span appSpanIn(Context context) {
    if (!Tracing.running().isOffered()) {
      return null;
    }
    Span current = Span.fromContext(context);
    boolean isOfApp =
        !(current instanceof StepSpan)
            // The app can also start a trace of its own in the middle of a request
            && current.getSpanContext().getTraceId().equals(span().getSpanContext().getTraceId());
    return isOfApp ? current : null;
  }

  /** Says whether this thread works on a request or job, so that a step can start. */
  public static boolean isInside() {
    return current() != NONE;
  }

  /** The step that work in a context belongs to. */
  public static Step in(Context context) {
    Step step = StepContext.stepIn(context);
    return step == null ? NONE : step;
  }

  /** The step that this thread works on. */
  public static Step current() {
    return in(Context.current());
  }

  /** The step that this thread works on, also after the app has let an exception escape. */
  static Step currentForSdk() {
    Step step = current();
    return step == NONE && Aftermath.step() != null ? Aftermath.step() : step;
  }

  /** What a line of the log or a value of a metric belongs to when this thread makes it. */
  public static Context contextForSdk() {
    Context context = Context.current();
    Step step = currentForSdk();
    if (Tracing.running().isOffered() && step == in(context) && !StepContext.isLeft(context)) {
      return context;
    }
    return step == NONE ? Context.root() : step.contextIn(Context.root()).with(step.asSpan);
  }

  /**
   * A context for OpenTelemetry in which a span is the current one. Only its ID goes in, because
   * the Java agent of OpenTelemetry forgets a span that it has not made itself.
   */
  static Context contextOf(Span span) {
    return Context.root().with(Span.wrap(span.getSpanContext()));
  }

  /** The request or job of this step has long ended, so nothing that starts now belongs to it. */
  boolean isLongOver() {
    return entry != null && entry.isLongOver(this);
  }

  /** Says whether this step is not over, or one around it is not. */
  boolean isRunning() {
    for (Step step = this; step != null; step = step.around) {
      synchronized (step) {
        if (!step.hasEnded) {
          return true;
        }
      }
    }
    return false;
  }

  /** Makes this the step that further work on this thread belongs to, until the scope is closed. */
  public Scope activate() {
    return this == NONE ? Scope.noop() : contextIn(Context.current()).makeCurrent();
  }

  /** A context whose work belongs to this step. */
  public Context contextIn(Context context) {
    return this == NONE ? context : new StepContext(context, this);
  }

  public Layer layer() {
    return options.layer();
  }

  Entry entry() {
    return entry;
  }

  /** The server that the step calls, such as {@code db:5432}, or nothing. */
  String server() {
    if (layer() != Layer.EXTERNAL && layer() != Layer.DB) {
      return null;
    }
    String host = options.attributes().get(Names.SERVER);
    Long port = options.attributes().get(Names.PORT);
    return host == null || port == null ? host : host + ":" + port;
  }

  /** Most lazy steps are never sent, so the span is made when something first needs it. */
  synchronized Span span() {
    if (span == null) {
      Tracing tracing = Tracing.running();
      span =
          tracing
              .tracer()
              .spanBuilder(options.name())
              .setParent(contextOf(parent))
              .setSpanKind(options.kind())
              .setStartTimestamp(startedAt, TimeUnit.NANOSECONDS)
              .setAttribute(Names.FRAMEWORK, tracing.framework())
              .setAttribute(Names.LAYER, options.layer().id())
              .setAttribute(Names.NATIVE, options.nativeName())
              .setAllAttributes(options.attributes())
              .startSpan();
    }
    return span;
  }

  /** Adds what is known only after the step has started. */
  public <T> void describe(AttributeKey<T> name, T value) {
    if (this != NONE) {
      Safely.run(() -> span().setAttribute(name, value));
    }
  }

  /** Gives the step a name that is known only after it has started. */
  public synchronized void rename(String name) {
    options = options.named(name);
    if (span != null) {
      span.updateName(name);
    }
  }

  /**
   * Makes sure that the step is sent, however short it was, because something ran inside it. It may
   * already have ended when work it left behind starts.
   */
  public void keep() {
    if (this == NONE) {
      return;
    }
    boolean isReady;
    synchronized (this) {
      if (isKept) {
        return;
      }
      isKept = true;
      isReady = hasEnded && !isUndecided;
    }
    if (around != null) {
      around.keep();
    }
    if (isReady) {
      send();
    }
  }

  private void send() {
    span().end(endedAt, TimeUnit.NANOSECONDS);
  }

  /** Says what went wrong, for a step that goes on or answers by itself instead of throwing. */
  public synchronized void report(Throwable thrown) {
    if (this != NONE) {
      reported = Failure.of(thrown);
    }
  }

  synchronized Failure reported() {
    return reported;
  }

  public void end() {
    end((Failure) null);
  }

  /** Ends a step that failed. The exception waits until it is known what the caller got for it. */
  public void end(Throwable thrown) {
    end(thrown == null ? null : Failure.of(thrown));
  }

  public void end(Failure failure) {
    if (this == NONE) {
      return;
    }
    Safely.run(() -> {
      Failure problem = failure == null ? reported() : failure;
      if (problem == null) {
        finish(false);
      } else if (finish(true)) {
        fail(problem);
      }
    });
  }

  /** Ends the step when its result is there, which can be long after the method returned it. */
  private void endWith(Object result, Function<Throwable, Failure> judge) {
    if (this == NONE || !(result instanceof CompletionStage<?> promise)) {
      end();
      return;
    }
    Safely.run(() ->
        promise.whenComplete((value, thrown) -> end(thrown == null ? null : judge.apply(thrown))));
  }

  /** Says what the request or job is about, when its URL does not tell. */
  public void describeEntry(String name, Attributes attributes) {
    if (entry != null) {
      Safely.run(() -> entry.describe(name, attributes));
    }
  }

  /** Says why the request or job failed, although its answer looks fine. */
  public void failEntry(Throwable thrown) {
    if (entry != null) {
      entry.fail(Failure.of(thrown));
    }
  }

  /** Ends the step together with its request or job, if nothing has ended it before. */
  public void endWithEntry() {
    if (entry != null) {
      entry.watch(this);
    }
  }

  /**
   * For work that turned out to be none, so the step is never sent. Says no when something already
   * ran inside it.
   */
  public synchronized boolean discard() {
    if (isKept || isUsed) {
      return false;
    }
    hasEnded = true;
    return true;
  }

  /** The clock of this request or job. */
  long now() {
    return clock.now();
  }

  /** How long after the start of this step it was. */
  double millisecondsAt(long time) {
    return (time - startedAt) / 1_000_000.0;
  }

  /** Says whether this was the first time. */
  boolean finish(boolean undecided) {
    boolean wasKept;
    synchronized (this) {
      if (hasEnded) {
        return false;
      }
      hasEnded = true;
      isUndecided = undecided;
      endedAt = clock.now();
      wasKept = isKept;
    }
    if (entry != null) {
      entry.forget(this);
    }
    if (undecided) {
      return true;
    }
    if (wasKept) {
      send();
    } else if (endedAt - startedAt >= NOTABLE) {
      keep();
    }
    return true;
  }

  private void fail(Failure failure) {
    if (entry == null) {
      decide(failure, Outcome.UNKNOWN);
    } else {
      entry.decideLater(this, failure);
    }
  }

  void decide(Failure failure, Outcome outcome) {
    Safely.run(() -> failure.record(this, outcome));
    boolean wasKept;
    synchronized (this) {
      isUndecided = false;
      wasKept = isKept;
    }
    if (wasKept) {
      send();
    } else {
      keep();
    }
  }
}
