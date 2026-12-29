package io.github.khonlabs.vittas.internal.core;

import java.sql.SQLException;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.function.Predicate;

/** Looks through an exception and everything that caused it. */
public final class Causes {

  /** A cause that leads back to itself must not hang. */
  private static final int ENOUGH = 32;

  /**
   * Code between two methods of the app that says nothing about what went wrong: the SDK, proxies
   * and reflection. An exception in a repository can have fifty of them before the app comes.
   */
  private static final List<String> NOISE =
      List.of(
          "io.github.khonlabs.vittas.internal.",
          "java.lang.reflect.",
          "jdk.internal.reflect.",
          "jdk.proxy",
          "org.springframework.aop.",
          "org.springframework.cglib.");

  private Causes() {}

  /** From the exception that the app sees to the root cause. */
  public static List<Throwable> of(Throwable thrown) {
    List<Throwable> chain = new ArrayList<>();
    for (Throwable cause = thrown;
        cause != null && chain.size() < ENOUGH;
        cause = cause.getCause()) {
      chain.add(cause);
    }
    return chain;
  }

  static Throwable rootOf(Throwable thrown) {
    List<Throwable> chain = of(thrown);
    Throwable root = chain.get(chain.size() - 1);
    for (Throwable cause : chain) {
      // What Java met below it, such as a closed channel, says less
      if (Unreachable.isIt(cause)) {
        root = cause;
      }
    }
    return root;
  }

  public static boolean any(Throwable thrown, Predicate<Throwable> test) {
    return of(thrown).stream().anyMatch(test);
  }

  /** An exception that wraps another one tells about the same event. */
  static boolean isSame(Throwable one, Throwable other) {
    return any(one, cause -> cause == other) || any(other, cause -> cause == one);
  }

  /** A library can make an exception again for the thread that waits for it. */
  static boolean isAlike(Throwable one, Throwable other) {
    Throwable root = rootOf(one);
    Throwable otherRoot = rootOf(other);
    return root.getClass() == otherRoot.getClass()
        && Objects.equals(root.getMessage(), otherRoot.getMessage());
  }

  /** The code that databases give an error, such as {@code 23505}. Empty for other exceptions. */
  static String sqlStateOf(Throwable thrown) {
    for (Throwable cause : of(thrown)) {
      if (cause instanceof SQLException error && error.getSQLState() != null) {
        return error.getSQLState();
      }
    }
    return "";
  }

  /**
   * The stack of the root cause, which goes on with what the exceptions around it add. An exception
   * from another thread does not say who waited for it.
   */
  static Set<StackTraceElement> stackOf(Throwable thrown) {
    Set<StackTraceElement> stack = new LinkedHashSet<>();
    List<Throwable> chain = of(thrown);
    for (int index = chain.size() - 1; index >= 0; index--) {
      addTo(stack, chain.get(index));
      for (Throwable note : chain.get(index).getSuppressed()) {
        // How Reactor says who waited for an exception from another thread
        if (String.valueOf(note.getMessage()).startsWith("#block terminated")) {
          addTo(stack, note);
        }
      }
    }
    return stack;
  }

  private static void addTo(Set<StackTraceElement> stack, Throwable thrown) {
    for (StackTraceElement frame : framesOf(thrown)) {
      if (!isNoise(frame.getClassName())) {
        stack.add(frame);
      }
    }
  }

  /** An exception of the app can have code of its own here, and says what it is without a stack. */
  private static StackTraceElement[] framesOf(Throwable thrown) {
    try {
      return Objects.requireNonNull(thrown.getStackTrace());
    } catch (Throwable mistake) {
      return new StackTraceElement[0];
    }
  }

  private static boolean isNoise(String type) {
    return NOISE.stream().anyMatch(type::startsWith) || type.contains("$$SpringCGLIB$$");
  }
}
