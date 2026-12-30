package io.github.khonlabs.vittas.internal.core;

import io.github.khonlabs.vittas.internal.clean.Message;
import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.StatusCode;
import java.util.function.BooleanSupplier;
import java.util.function.Function;

/**
 * An exception that a step ended with.
 *
 * @param isAnswer whether it told the caller what is wrong, over a protocol without a status. Only
 *     asked when the request has ended.
 * @param isElsewhere it comes from a thread of a library, so its stack does not show the code of
 *     the app. The step that waited for the library knows more, and records it if there is one.
 */
public record Failure(Throwable thrown, BooleanSupplier isAnswer, boolean isElsewhere) {

  /** Gives the message of an exception that is about input, or nothing for any other. */
  private static volatile Function<Throwable, String> invalidIn = thrown -> null;

  /** Only the framework knows which exceptions are about what the caller sent. */
  public static void describeInput(Function<Throwable, String> describe) {
    invalidIn = describe;
  }

  public static Failure of(Throwable thrown) {
    return new Failure(thrown, () -> false, false);
  }

  public static Failure unless(BooleanSupplier isAnswer, Throwable thrown) {
    return new Failure(thrown, isAnswer, false);
  }

  public static Failure elsewhere(Throwable thrown) {
    return new Failure(thrown, () -> false, true);
  }

  void record(Step step, Outcome outcome) {
    Span span = step.span();
    span.setAttribute(Names.ERROR_TYPE, typeOf(thrown));
    if (!isFailure(step.layer(), outcome)) {
      return;
    }
    span.setStatus(StatusCode.ERROR, messageOf(thrown, step.server()));
    if (step.entry() == null || step.entry().isNew(this)) {
      span.addEvent("exception", describe(thrown, step.server()));
    }
  }

  public static Attributes describe(Throwable thrown) {
    return describe(thrown, null);
  }

  /**
   * Describes the root cause, because the exceptions around it only say which libraries it passed.
   */
  private static Attributes describe(Throwable thrown, String server) {
    String type = typeOf(thrown);
    String message = messageOf(thrown, server);
    StringBuilder stack = new StringBuilder(type).append(": ").append(message);
    Causes.stackOf(thrown).forEach(frame -> stack.append("\n\tat ").append(frame));
    return Attributes.of(
        Names.EXCEPTION_TYPE, type,
        Names.EXCEPTION_MESSAGE, message,
        Names.EXCEPTION_STACK, stack.toString());
  }

  /**
   * Java throws exceptions for things that are expected too, such as an order that does not exist.
   * Whether it was expected shows in what the app made of it.
   */
  private boolean isFailure(Layer layer, Outcome outcome) {
    if (isAnswer.getAsBoolean() || outcome == Outcome.ABANDONED && isDisconnected(thrown)) {
      return false;
    }
    return switch (layer) {
      case EXTERNAL -> true;
      // Such as an email address that is already taken
      case DB -> outcome != Outcome.REJECTED || !isConstraint();
      case PROVIDER -> outcome == Outcome.FAILED || outcome == Outcome.UNKNOWN;
      default -> outcome != Outcome.REJECTED;
    };
  }

  /** Databases number their errors by the SQL standard, and 23 is for data that breaks a rule. */
  private boolean isConstraint() {
    return Causes.sqlStateOf(thrown).startsWith("23");
  }

  /** Every server has an exception of its own for a caller who has closed the connection. */
  public static boolean isDisconnected(Throwable thrown) {
    return Causes.any(
        thrown,
        cause ->
            switch (cause.getClass().getSimpleName()) {
              case "ClientAbortException", "EofException", "AsyncRequestNotUsableException" -> true;
              default -> false;
            });
  }

  static String typeOf(Throwable thrown) {
    String state = Causes.sqlStateOf(thrown);
    return state.isEmpty() ? Causes.rootOf(thrown).getClass().getName() : state;
  }

  /** The message is code of the app, which can fail as well. */
  static String messageOf(Throwable thrown, String server) {
    try {
      String invalid = invalidIn.apply(thrown);
      if (invalid != null) {
        return invalid;
      }
      Throwable root = Causes.rootOf(thrown);
      String message =
          Unreachable.isIt(root) ? Unreachable.describe(thrown, root, server) : root.getMessage();
      return message == null ? "" : Message.clean(message);
    } catch (Throwable mistake) {
      return "The exception could not say what it is";
    }
  }
}
