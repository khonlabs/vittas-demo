package io.github.khonlabs.vittas.internal.core;

import java.util.concurrent.ThreadFactory;

/** Threads of the SDK itself. An app that has nothing left to do ends, although they still run. */
public final class Threads {

  private Threads() {}

  public static ThreadFactory named(String name) {
    return work -> {
      Thread thread = new Thread(work, name);
      thread.setDaemon(true);
      // The first one is from the app, and would keep all of it in memory after it was undeployed
      thread.setContextClassLoader(null);
      return thread;
    };
  }
}
