package io.github.khonlabs.vittas.internal.send;

import io.github.khonlabs.vittas.internal.core.Names;
import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.Tracing;
import io.opentelemetry.api.GlobalOpenTelemetry;
import io.opentelemetry.api.OpenTelemetry;
import io.opentelemetry.api.trace.Tracer;
import java.util.Objects;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.function.Consumer;

/**
 * Starts the SDK once for the whole process.
 *
 * <p>That takes three steps. The settings are known before the app has made anything. The SDK sends
 * once the app has made everything, and only when the app is ready is it clear whether it uses
 * OpenTelemetry by itself.
 */
public final class Sdk {

  /** The build writes it into the jar. */
  public static final String VERSION =
      Objects.requireNonNullElse(Sdk.class.getPackage().getImplementationVersion(), "unknown");

  private record Plan(String framework, Settings settings) {}

  private static Plan plan;
  private static volatile OpenTelemetry telemetry;
  private static volatile Runnable flush = () -> {};

  /**
   * Without a lock, because the log of the app comes by here, and whoever holds the lock of its
   * logger may be waiting for this class.
   */
  private static final Queue<Consumer<OpenTelemetry>> WAITING = new ConcurrentLinkedQueue<>();

  private static boolean hasWarned;

  private Sdk() {}

  /** Does the work once the SDK sends data, which can be right now or never. */
  public static void whenStarted(Consumer<OpenTelemetry> work) {
    WAITING.add(work);
    if (telemetry != null) {
      doWaiting();
    }
  }

  private static void doWaiting() {
    Consumer<OpenTelemetry> work;
    while ((work = WAITING.poll()) != null) {
      Consumer<OpenTelemetry> next = work;
      Safely.run(() -> next.accept(telemetry));
    }
  }

  /** Where the logs and metrics of the app go, or nothing before the SDK has started. */
  public static OpenTelemetry telemetry() {
    return telemetry;
  }

  /** Sends everything that is waiting. Takes at most two seconds. */
  public static void flush() {
    Safely.run(flush);
  }

  /**
   * Remembers what to start. Says no when the app is not going to be measured.
   *
   * @param isTest a test needs no key, and no warning about it either
   */
  public static synchronized boolean prepare(String framework, Settings settings, boolean isTest) {
    plan = null;
    if (settings.isDisabled()) {
      return false;
    }
    if (settings.apiKey().isEmpty()) {
      if (!hasWarned && !isTest) {
        hasWarned = true;
        Safely.warn(
            "No API key is set, so nothing is sent."
                + " Set the variables from the Connect page, or put them into .env");
      }
      return false;
    }
    plan = new Plan(framework, settings);
    return true;
  }

  public static synchronized boolean isPrepared() {
    return plan != null;
  }

  /**
   * Starts sending what {@link #prepare} remembered. Doing it again does nothing.
   *
   * <p>Measuring must never stop an app from starting, so wrong settings only cause a warning and
   * the app runs unmeasured.
   *
   * @return whether it did not run before
   */
  public static synchronized boolean start() {
    if (plan == null || Tracing.running() != null) {
      return false;
    }
    try {
      plan.settings().checkApiKey();
      Pipeline pipeline = new Pipeline(plan.framework(), plan.settings());
      OpenTelemetry own = pipeline.build();
      flush = pipeline::flush;
      Tracing.start(new Tracing(plan.framework(), tracerOf(own), false));
      telemetry = own;
      doWaiting();
      return true;
    } catch (Throwable mistake) {
      Safely.warn("Could not start. Your app keeps running without sending anything: " + mistake);
      return false;
    }
  }

  /**
   * Lets libraries that use OpenTelemetry send to Vittas as well, if the place where they look for
   * it is still free. An app that measures itself with OpenTelemetry keeps it, and the SDK runs
   * beside it.
   */
  public static synchronized void offer() {
    if (Tracing.running() == null || hasAgent()) {
      return;
    }
    try {
      GlobalOpenTelemetry.set(telemetry);
    } catch (IllegalStateException taken) {
      return;
    }
    Tracing.start(new Tracing(plan.framework(), Tracing.running().tracer(), true));
  }

  /** The agent of OpenTelemetry measures an app from outside, so no bean tells about it. */
  private static boolean hasAgent() {
    try {
      Class.forName(
          "io.opentelemetry.javaagent.OpenTelemetryAgent",
          false,
          ClassLoader.getSystemClassLoader());
      return true;
    } catch (ClassNotFoundException missing) {
      return false;
    }
  }

  private static Tracer tracerOf(OpenTelemetry telemetry) {
    return telemetry.tracerBuilder(Names.SCOPE).setInstrumentationVersion(VERSION).build();
  }
}
