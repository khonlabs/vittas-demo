package io.github.khonlabs.vitthas.internal.metrics;

import io.github.khonlabs.vitthas.internal.core.Safely;
import io.opentelemetry.api.common.AttributeKey;
import io.opentelemetry.api.common.Attributes;
import java.lang.ref.WeakReference;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;
import java.util.function.ToDoubleFunction;

/**
 * A query that waits for a free connection looks slow, although the database never saw it. These
 * two gauges tell the difference.
 *
 * <p>Metrics are sent every 30 seconds. A pool that is only looked at that often hides a rush of a
 * few seconds, so each value is the average of a look every second.
 */
public final class Pools {

  private static final AttributeKey<String> POOL =
      AttributeKey.stringKey("db.client.connection.pool.name");
  private static final AttributeKey<String> STATE =
      AttributeKey.stringKey("db.client.connection.state");

  private static final List<Pool<?>> KNOWN = new CopyOnWriteArrayList<>();

  /**
   * What a pool of connections says about itself.
   *
   * @param used connections that run a query or belong to a transaction
   * @param waiting threads that cannot go on until a connection is free
   */
  public record Use(double used, double waiting) {}

  private Pools() {}

  /** Measures a pool for as long as the app has it. */
  public static <T> void watch(String name, T pool, Function<T, Use> read) {
    KNOWN.add(new Pool<>(name, new WeakReference<>(pool), read, new Average(), new Average()));
  }

  static void start() {
    Instruments.gauges(
        "db.client.connection.count",
        "{connection}",
        "Busy with a query or a transaction",
        gauge ->
            averages(pool -> pool.used().next())
                .forEach(
                    (name, used) -> gauge.record(used, Attributes.of(POOL, name, STATE, "used"))));
    Instruments.gauges(
        "db.client.connection.pending_requests",
        "{request}",
        "Queries that wait until one is free",
        gauge ->
            averages(pool -> pool.waiting().next())
                .forEach((name, waiting) -> gauge.record(waiting, Attributes.of(POOL, name))));
    Executors.newSingleThreadScheduledExecutor(
            work -> {
              Thread thread = new Thread(work, "vitthas-pools");
              thread.setDaemon(true);
              return thread;
            })
        .scheduleAtFixedRate(() -> Safely.run(Pools::look), 1, 1, TimeUnit.SECONDS);
  }

  private static void look() {
    KNOWN.removeIf(pool -> !pool.look());
  }

  /** Pools with the same name are added up. */
  private static Map<String, Double> averages(ToDoubleFunction<Pool<?>> read) {
    look();
    Map<String, Double> averages = new HashMap<>();
    KNOWN.forEach(pool -> averages.merge(pool.name(), read.applyAsDouble(pool), Double::sum));
    return averages;
  }

  private record Pool<T>(
      String name,
      WeakReference<T> reference,
      Function<T, Use> read,
      Average used,
      Average waiting) {

    /** Says no when the app has let go of the pool. */
    boolean look() {
      T pool = reference.get();
      if (pool == null) {
        return false;
      }
      Use use = read.apply(pool);
      used.add(use.used());
      waiting.add(use.waiting());
      return true;
    }
  }

  /** The average of everything since the last time it was read. */
  private static final class Average {

    private double sum;
    private int count;

    synchronized void add(double value) {
      sum += value;
      count++;
    }

    synchronized double next() {
      double average = count == 0 ? 0 : sum / count;
      sum = 0;
      count = 0;
      return average;
    }
  }
}
