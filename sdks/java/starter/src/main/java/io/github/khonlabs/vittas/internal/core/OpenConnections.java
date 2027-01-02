package io.github.khonlabs.vittas.internal.core;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Predicate;

/**
 * WebSockets that are open, each with what ends its request. A server tells the request and the
 * handler of its messages about a connection, and both know only the key that the client sent.
 */
public final class OpenConnections {

  /** Whether the SDK will hear when a connection of this handler is closed. */
  private static volatile Predicate<Object> isWatched = handler -> false;

  private static final Map<String, Runnable> OPEN = new ConcurrentHashMap<>();

  private OpenConnections() {}

  public static void watchThoseOf(Predicate<Object> handlers) {
    isWatched = handlers;
  }

  /**
   * Ends the request when its connection is closed, or right away when nobody would say so.
   *
   * @param handler what Spring found for the request
   * @param key the header {@code Sec-WebSocket-Key}
   */
  static void endWith(Object handler, String key, Runnable end) {
    if (key == null || !isWatched.test(handler)) {
      end.run();
      return;
    }
    Runnable before = OPEN.put(key, end);
    // A client has to make a new key for each connection, but may not
    if (before != null) {
      before.run();
    }
  }

  public static void closed(String key) {
    Runnable end = key == null ? null : OPEN.remove(key);
    if (end != null) {
      end.run();
    }
  }
}
