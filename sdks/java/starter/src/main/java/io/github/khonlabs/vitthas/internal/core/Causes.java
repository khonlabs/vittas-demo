package io.github.khonlabs.vitthas.internal.core;

import java.sql.SQLException;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Predicate;
import java.util.regex.Pattern;

/** Looks through an exception and everything that caused it. */
public final class Causes {

  /** A cause that leads back to itself must not hang. */
  private static final int ENOUGH = 32;

  /**
   * Code between two methods of the app that says nothing about what went wrong: the SDK, proxies
   * and reflection. An exception in a repository can have fifty of them before the app comes.
   */
  private static final Pattern NOISE =
      Pattern.compile(
          "^(?:"
              + "io\\.github\\.khonlabs\\.vitthas\\.internal\\."
              + "|java\\.lang\\.reflect\\.|jdk\\.internal\\.reflect\\.|jdk\\.proxy\\d*\\."
              + "|org\\.springframework\\.(?:aop|cglib)\\."
              + ")|\\$\\$SpringCGLIB\\$\\$");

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
    return chain.get(chain.size() - 1);
  }

  public static boolean any(Throwable thrown, Predicate<Throwable> test) {
    return of(thrown).stream().anyMatch(test);
  }

  /** An exception that wraps another one tells about the same event. */
  static boolean isSame(Throwable one, Throwable other) {
    return any(one, cause -> cause == other) || any(other, cause -> cause == one);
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
      for (StackTraceElement frame : chain.get(index).getStackTrace()) {
        if (!NOISE.matcher(frame.getClassName()).find()) {
          stack.add(frame);
        }
      }
    }
    return stack;
  }
}
