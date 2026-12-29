package io.github.khonlabs.vittas;

import io.github.khonlabs.vittas.internal.core.Job;
import io.github.khonlabs.vittas.internal.core.Layer;
import io.github.khonlabs.vittas.internal.core.Moment;
import io.github.khonlabs.vittas.internal.core.Propagation;
import io.github.khonlabs.vittas.internal.core.Step;
import io.github.khonlabs.vittas.internal.core.StepOptions;
import io.github.khonlabs.vittas.internal.metrics.Instruments;
import io.github.khonlabs.vittas.internal.outgoing.TracedHttpClient;
import io.github.khonlabs.vittas.internal.send.Sdk;
import java.net.http.HttpClient;
import java.util.Map;
import java.util.function.DoubleSupplier;

/**
 * What an app can tell Vittas. The starter measures a Spring Boot app without any of it.
 *
 * <p>Everything here does nothing in an app without an API key, such as in its tests.
 */
public final class Vittas {

  private Vittas() {}

  /** Work of the app, which may throw what it wants. */
  @FunctionalInterface
  public interface Work<T, E extends Throwable> {
    T run() throws E;
  }

  /** Work of the app that gives nothing back. */
  @FunctionalInterface
  public interface Task<E extends Throwable> {
    void run() throws E;
  }

  /**
   * Measures code that is not a method of a bean, or one that a bean calls on itself.
   *
   * @param name such as {@code render the invoice}
   */
  public static <T, E extends Throwable> T trace(String name, Work<T, E> work) throws E {
    return Step.measure(StepOptions.of(name, Layer.PROVIDER, "service method").lazy(), work::run);
  }

  /** The same for code that gives nothing back. */
  public static <E extends Throwable> void trace(String name, Task<E> task) throws E {
    trace(name, asWork(task));
  }

  /**
   * Says what went wrong, for code that catches an exception and answers by itself. Whether it
   * counts as a failure depends on the answer.
   */
  public static void recordError(Throwable thrown) {
    Step.current().report(thrown);
  }

  /**
   * Runs one background job, such as a message of a queue that Spring does not listen to.
   *
   * @param name of the queue or the schedule, such as {@code receipts}
   * @param headers what {@link #headers} gave where the message was sent. With them, the job
   *     continues that trace.
   */
  public static <E extends Throwable> void job(
      String name, Map<String, String> headers, Task<E> task) throws E {
    Job.run(StepOptions.of(name, Layer.JOB, "job"), headers::get, asWork(task)::run);
  }

  /** Runs one background job that nobody asked for, such as one of a schedule. */
  public static <E extends Throwable> void job(String name, Task<E> task) throws E {
    job(name, Map.of(), task);
  }

  /**
   * What a message has to carry so that whoever handles it continues this trace. Empty outside of a
   * request or job.
   */
  public static Map<String, String> headers() {
    return Propagation.headers();
  }

  /**
   * Makes work on a thread that Spring does not manage belong to the request or job that starts it,
   * as in {@code new Thread(Vittas.wrap(task))}.
   */
  public static Runnable wrap(Runnable task) {
    return Moment.now().wrap(task);
  }

  /**
   * Measures the requests of a client that is no bean, as in {@code
   * Vittas.trace(HttpClient.newHttpClient())}. Those of beans are measured already.
   */
  public static HttpClient trace(HttpClient client) {
    return TracedHttpClient.of(client);
  }

  /** Counts something that happens in the app. */
  public static Counter counter(String name) {
    return counter(name, "", "");
  }

  /**
   * @param unit such as {@code By} for bytes, or empty
   */
  public static Counter counter(String name, String unit, String description) {
    return Instruments.counter(name, unit, description);
  }

  /** Measures something whose size matters. Vittas shows its percentiles. */
  public static Histogram histogram(String name) {
    return histogram(name, "", "");
  }

  /**
   * @param unit such as {@code ms}, or empty
   */
  public static Histogram histogram(String name, String unit, String description) {
    return Instruments.histogram(name, unit, description);
  }

  /** Reads a value that goes up and down each time metrics are sent. */
  public static void gauge(String name, DoubleSupplier read) {
    gauge(name, "", "", read);
  }

  /**
   * @param unit such as {@code {order}}, or empty
   */
  public static void gauge(String name, String unit, String description, DoubleSupplier read) {
    Instruments.gauge(name, unit, description, read);
  }

  /** Sends everything that is waiting, which takes at most two seconds. Spring does it at exit. */
  public static void flush() {
    Sdk.flush();
  }

  private static <E extends Throwable> Work<Void, E> asWork(Task<E> task) {
    return () -> {
      task.run();
      return null;
    };
  }
}
