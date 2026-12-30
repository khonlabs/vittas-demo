package io.github.khonlabs.vittas.internal.core;

import java.net.ConnectException;
import java.net.NoRouteToHostException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.net.http.HttpConnectTimeoutException;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Says which server could not be reached. The exceptions of Java only say that a connection was
 * refused, but the step knows where to, and so do the exceptions of the library that wanted it.
 */
final class Unreachable {

  /** {@code http://stock:8080/items}, {@code db:5432} or {@code redis/<unresolved>:6379}. */
  private static final Pattern ADDRESS =
      Pattern.compile(
          "https?://(?:[^\\s/@\"]*+@)?(?<site>[\\w.-]+(?::\\d+)?)|(?<host>[\\w.-]*[a-zA-Z0-9])(?:/[^\\s:]*)?(?<port>:\\d+)\\b");

  private Unreachable() {}

  static boolean isIt(Throwable root) {
    return root instanceof ConnectException
        || root instanceof NoRouteToHostException
        || root instanceof UnknownHostException
        || root instanceof HttpConnectTimeoutException
        || root instanceof SocketTimeoutException && isAboutConnecting(root.getMessage());
  }

  private static boolean isAboutConnecting(String message) {
    return message != null && message.toLowerCase().startsWith("connect");
  }

  /**
   * The message of an exception that says so.
   *
   * @param server where the step went, or nothing when it does not know
   */
  static String describe(Throwable thrown, Throwable root, String server) {
    String message = root.getMessage();
    if (root instanceof UnknownHostException) {
      return "Unknown host: " + message;
    }
    // The client of Java leaves it empty, and others put more words around the same text
    String text =
        message == null
            ? "Could not connect"
            : message.contains("Connection refused") ? "Connection refused" : message;
    String address = server == null ? addressIn(thrown) : server;
    return address == null ? text : text + ": " + address;
  }

  private static String addressIn(Throwable thrown) {
    for (Throwable cause : Causes.of(thrown)) {
      Matcher found = ADDRESS.matcher(String.valueOf(cause.getMessage()));
      if (found.find()) {
        String site = found.group("site");
        return site == null ? found.group("host") + found.group("port") : site;
      }
    }
    return null;
  }
}
