package io.github.khonlabs.vitthas.internal.send;

import io.github.khonlabs.vitthas.internal.core.Names;
import io.github.khonlabs.vitthas.internal.core.Safely;
import io.github.khonlabs.vitthas.internal.core.Tracing;
import io.opentelemetry.api.GlobalOpenTelemetry;
import io.opentelemetry.api.OpenTelemetry;
import io.opentelemetry.api.trace.Tracer;
import io.opentelemetry.api.trace.TracerProvider;
import io.opentelemetry.sdk.OpenTelemetrySdk;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.function.Consumer;
import java.util.logging.Logger;
import java.util.stream.Stream;

/**
 * Starts the SDK once for the whole process.
 *
 * <p>That takes two steps. The settings are known before the app has made anything, and only once
 * it has made everything is it clear whether it uses OpenTelemetry by itself.
 */
public final class Sdk {

  /** The build writes it into the jar. */
  public static final String VERSION =
      Objects.requireNonNullElse(Sdk.class.getPackage().getImplementationVersion(), "unknown");

  /** They print a warning for each batch that cannot be sent. {@link Connection} says it once. */
  private static final List<Logger> NOISY =
      Stream.of(
              "io.opentelemetry.exporter.internal.http.HttpExporter",
              "io.opentelemetry.exporter.otlp.internal.HttpExporter")
          .map(Logger::getLogger)
          .toList();

  private record Plan(String framework, Settings settings) {}

  private static Plan plan;
  private static volatile OpenTelemetry telemetry;
  private static volatile Runnable flush = () -> {};
  private static List<Consumer<OpenTelemetry>> waiting = new ArrayList<>();
  private static boolean hasWarned;

  private Sdk() {}

  /** Does the work once the SDK sends data, which can be right now or never. */
  public static synchronized void whenStarted(Consumer<OpenTelemetry> work) {
    if (telemetry == null) {
      waiting.add(work);
    } else {
      Safely.run(() -> work.accept(telemetry));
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
   * @param others what the app already measures itself with, or nothing. Then the SDK only adds its
   *     steps, and they are sent the way the app sends the rest.
   * @return whether the SDK now sends traces, logs and metrics by itself, and did not before
   */
  public static synchronized boolean start(OpenTelemetry others) {
    if (plan == null || Tracing.running() != null && Tracing.running().ownsSpans()) {
      return false;
    }
    try {
      if (others != null || hasAgent()) {
        join(others == null ? GlobalOpenTelemetry.get() : others);
        return false;
      }
      return Tracing.running() == null && connect();
    } catch (Throwable mistake) {
      Safely.warn("Could not start. Your app keeps running without sending anything: " + mistake);
      return false;
    }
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

  private static boolean connect() {
    Pipeline pipeline = new Pipeline(plan.framework(), plan.settings());
    OpenTelemetrySdk own = pipeline.build();
    try {
      GlobalOpenTelemetry.set(own);
    } catch (IllegalStateException taken) {
      OpenTelemetry others = GlobalOpenTelemetry.get();
      // A library that asked for it too early leaves one behind that does nothing
      if (others.getTracerProvider() != TracerProvider.noop()) {
        own.close();
        join(others);
        return false;
      }
    }
    NOISY.forEach(logger -> logger.setFilter(line -> false));
    flush = pipeline::flush;
    run(own, true);
    return true;
  }

  private static void join(OpenTelemetry others) {
    if (Tracing.running() == null) {
      Safely.warn(
          "This app already sets up OpenTelemetry, so only framework steps are added and sent the"
              + " way you configured");
    }
    run(others, false);
  }

  private static void run(OpenTelemetry with, boolean ownsSpans) {
    telemetry = with;
    Tracing.start(new Tracing(plan.framework(), tracerOf(with), ownsSpans));
    waiting.forEach(work -> Safely.run(() -> work.accept(with)));
    waiting = List.of();
  }

  private static Tracer tracerOf(OpenTelemetry telemetry) {
    return telemetry.tracerBuilder(Names.SCOPE).setInstrumentationVersion(VERSION).build();
  }
}
