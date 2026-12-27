package io.github.khonlabs.vitthas.internal.core;

/**
 * A function around the rest of a request, such as a filter.
 *
 * <p>It works twice, before it calls the functions behind it and after they return. Those are two
 * steps, so neither of them counts the time of the others. The second one is only sent when it did
 * something.
 */
public final class Passage {

  private final HttpRequest request;
  private final StepOptions options;
  private Step step;
  private boolean hasGoneOn;

  /** What went wrong in the functions behind this one, which passes through it on the way out. */
  private Throwable passing;

  private Passage(HttpRequest request, StepOptions options) {
    this.request = request;
    this.options = options;
    this.step = request.begin(options);
  }

  public static Passage enter(HttpRequest request, StepOptions options) {
    return Safely.get(() -> new Passage(request, options), null);
  }

  /** It calls the functions behind it. */
  public void goOn() {
    Safely.run(() -> {
      hasGoneOn = true;
      request.end(step, null);
    });
  }

  /** The functions behind it have returned. */
  public void comeBack(Throwable thrown) {
    Safely.run(() -> {
      passing = thrown;
      step = request.begin(options.named(options.name() + " after next()").lazy());
    });
  }

  public void leave(Throwable thrown) {
    Safely.run(() -> {
      // Who answered the request is worth knowing, however fast it was
      if (!hasGoneOn) {
        step.keep();
      }
      boolean isPassing = thrown != null && passing != null && Causes.isSame(thrown, passing);
      request.end(step, isPassing ? null : thrown);
    });
  }
}
