package io.github.khonlabs.vitthas.internal.core;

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
      new Step(null, StepOptions.of("", Layer.PROVIDER, ""), null, null, Clock.start());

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

  private final Tracing tracing;
  private StepOptions options;
  private final Step around;
  private final Entry entry;
  private final int depth;
  private final Clock clock;
  private final long startedAt;

  /** What it goes under: a span that the app made with OpenTelemetry, or a trace from elsewhere. */
  private final Context parent;

  /** Stands for this step wherever OpenTelemetry looks for the current span. */
  final StepSpan asSpan = new StepSpan(this);

  private Span span;
  private boolean isKept;
  private boolean hasEnded;
  private long endedAt;

  /** It failed, and nobody knows yet what the caller got for it. */
  private boolean isUndecided;

  /** What the app said about it with {@code Vitthas.recordError}. */
  private Failure reported;

  private Step(Tracing tracing, StepOptions options, Step around, Context parent, Clock clock) {
    this(tracing, options, around, around == null ? null : around.entry, parent, clock);
  }

  private Step(
      Tracing tracing, StepOptions options, Step around, Entry entry, Context parent, Clock clock) {
    this.tracing = tracing;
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
    Tracing tracing = Tracing.running();
    Span current = Span.fromContextOrNull(context);
    // The trace of another service is not a request of this one
    if (tracing == null || current == null || !current.isRecording()) {
      return NONE;
    }
    Step around = StepContext.stepIn(context);
    if (around != null && around.depth == MAX_DEPTH) {
      return NONE;
    }
    Clock clock = around == null ? Clock.start() : around.clock;
    Span parent = around == null || around.isBelow(current) ? current : around.forOthers();
    Step step = new Step(tracing, options, around, Context.root().with(parent), clock);
    // Spans that others start inside can reach us only when the SDK set up OpenTelemetry itself
    if (!options.isLazy() || !tracing.ownsSpans()) {
      step.keep();
      step.span();
    }
    return step;
  }

  /**
   * Starts a request or job. They are always sent, and can go on with the trace of another service.
   */
  static Step startEntry(Tracing tracing, StepOptions options, Context parent) {
    Step step = new Step(tracing, options, null, new Entry(), parent, Clock.start());
    step.entry.begin(step);
    step.isKept = true;
    step.span();
    return step;
  }

  /** The request that the app measures by itself, which the steps of the SDK go under. */
  static Step foreignEntry(Tracing tracing, StepOptions options, Span span) {
    Step step = new Step(tracing, options, null, new Entry(), Context.root(), Clock.start());
    step.entry.begin(step);
    step.isKept = true;
    step.span = span;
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

  /**
   * What OpenTelemetry gets for the current span while this step runs. An app that uses it by
   * itself gets the span itself, because its agent does not know the one that stands for a step.
   */
  Span forOthers() {
    return tracing.ownsSpans() ? asSpan : span();
  }

  /**
   * Whether the app made this span by itself, somewhere inside the step. The agent also gives the
   * span of a step that this one is in.
   */
  boolean isBelow(Span current) {
    if (current instanceof StepSpan) {
      return false;
    }
    String id = current.getSpanContext().getSpanId();
    for (Step step = this; step != null && !tracing.ownsSpans(); step = step.around) {
      if (step.span().getSpanContext().getSpanId().equals(id)) {
        return false;
      }
    }
    return true;
  }

  /** Says whether this thread works on a request or job, so that a step can start. */
  public static boolean isInside() {
    Span current = Span.fromContextOrNull(Context.current());
    return Tracing.running() != null && current != null && current.isRecording();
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

  /**
   * For work that this thread leaves to another one, and that belongs to the step of this moment.
   */
  public static Context contextNow() {
    Context context = Context.current();
    return in(context).contextIn(context);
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
      span =
          tracing
              .tracer()
              .spanBuilder(options.name())
              .setParent(parent)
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
      entry.whenDecided(outcome -> end());
    }
  }

  /**
   * For work that turned out to be none, so the step is never sent. Says no when something already
   * ran inside it.
   */
  public synchronized boolean discard() {
    if (isKept) {
      return false;
    }
    hasEnded = true;
    return true;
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
    boolean isWaiting =
        entry != null
            && (failure.isElsewhere()
                ? entry.whenAllDecided(outcome -> decide(failure, outcome))
                : entry.whenDecided(outcome -> decide(failure, outcome)));
    if (!isWaiting) {
      decide(failure, Outcome.UNKNOWN);
    }
  }

  private void decide(Failure failure, Outcome outcome) {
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
