package io.github.khonlabs.vitthas.internal.core;

import java.util.concurrent.ThreadFactory;

/** Threads of the SDK itself. An app that has nothing left to do ends, although they still run. */
public final class Threads {

  private Threads() {}

  public static ThreadFactory named(String name) {
    return work -> {
      Thread thread = new Thread(work, name);
      thread.setDaemon(true);
      return thread;
    };
  }
}
