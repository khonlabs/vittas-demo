package io.github.khonlabs.vitthas.internal.core;

/** What the caller of a request or job got. */
enum Outcome {
  /** The work goes on after the caller got its answer, or nobody asked for it. */
  UNKNOWN,
  SUCCEEDED,
  /** The app works correctly, and says that the caller made a mistake. */
  REJECTED,
  FAILED,
  /** The caller did not wait for the answer. */
  ABANDONED;

  static Outcome of(int status) {
    if (status >= 500) {
      return FAILED;
    }
    return status >= 400 ? REJECTED : SUCCEEDED;
  }
}
