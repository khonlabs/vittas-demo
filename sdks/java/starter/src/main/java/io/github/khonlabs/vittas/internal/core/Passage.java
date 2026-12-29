package io.github.khonlabs.vittas.internal.core;

/**
 * A function around the rest of a request, such as a filter.
 *
 * <p>It works twice, before it calls the functions behind it and after they return. Those are two
 * steps, so neither of them counts the time of the others. The second one is only sent when it did
 * something.
 */
public final class Passage {

  private final HttpRequest request;
  private final StepOptions afterwards;
  private Step step;
  private boolean hasGoneOn;

  /** What went wrong in the functions behind this one, which passes through it on the way out. */
  private Throwable passing;

  private Passage(HttpRequest request, StepOptions options, StepOptions afterwards) {
    this.request = request;
    this.afterwards = afterwards;
    this.step = request.begin(options);
  }

  /**
   * @param afterwards what {@link StepOptions#afterwards} gives, which is the same for every
   *     request
   */
  public static Passage enter(HttpRequest request, StepOptions options, StepOptions afterwards) {
    return Safely.get(() -> new Passage(request, options, afterwards), null);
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
      step = request.begin(afterwards);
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
