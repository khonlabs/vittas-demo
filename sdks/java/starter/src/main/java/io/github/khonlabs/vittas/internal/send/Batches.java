package io.github.khonlabs.vittas.internal.send;

import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.Threads;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.LockSupport;
import java.util.function.Function;
import java.util.function.ToIntFunction;

/**
 * Collects what the threads of the app measure, and packs it on a thread of its own. The app only
 * puts something into a queue, and never waits for a lock.
 */
final class Batches<T> {

  /** The first trace should show up as soon as the user tries a request. */
  private static final long INTERVAL = TimeUnit.SECONDS.toNanos(1);

  private final Waiting<T> waiting;
  private final Function<List<T>, byte[]> pack;
  private final Outbox outbox;
  private final Connection connection;
  private final Thread worker;

  /**
   * @param weigh about how many letters an item keeps in memory
   */
  Batches(
      Signal signal,
      ToIntFunction<T> weigh,
      Function<List<T>, byte[]> pack,
      Outbox outbox,
      Connection connection) {
    this.waiting = new Waiting<>(weigh);
    this.pack = pack;
    this.outbox = outbox;
    this.connection = connection;
    this.worker = Threads.named("vittas-" + signal.id()).newThread(this::work);
    worker.start();
  }

  /**
   * @param isEssential there is still room for it when there is none for the others. A trace
   *     without a few of its steps is worth more than one without its request.
   */
  void add(T item, boolean isEssential) {
    boolean wasBatch = waiting.isBatch();
    if (!waiting.add(item, isEssential)) {
      connection.dropped(1);
    } else if (!wasBatch && waiting.isBatch()) {
      LockSupport.unpark(worker);
    }
  }

  private void work() {
    while (true) {
      LockSupport.parkNanos(this, INTERVAL);
      // Whatever goes wrong with one batch, the next one is a new chance
      Safely.run(this::packAll);
    }
  }

  /** Hands over everything that is waiting. Also called by a thread that flushes. */
  synchronized void packAll() {
    List<T> batch;
    while (!(batch = waiting.take()).isEmpty()) {
      outbox.post(batch, pack);
    }
  }
}
