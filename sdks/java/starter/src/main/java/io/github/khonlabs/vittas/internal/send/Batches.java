package io.github.khonlabs.vittas.internal.send;

import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.Threads;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.locks.LockSupport;
import java.util.function.Function;
import java.util.zip.Deflater;
import java.util.zip.GZIPOutputStream;

/**
 * Collects what the threads of the app measure, and packs it on a thread of its own. The app only
 * puts something into a queue, and never waits for a lock.
 */
final class Batches<T> {

  /** The first trace should show up as soon as the user tries a request. */
  private static final long INTERVAL = TimeUnit.SECONDS.toNanos(1);

  /** Enough to pack them right away. */
  private static final int ENOUGH = 512;

  /** A busy app fills larger batches, so that a slow connection can keep up with it. */
  private static final int MAX_BATCH = 2_048;

  /**
   * Above this, new items are dropped. Better than using memory without end while the app measures
   * faster than one thread can pack.
   */
  private static final int MAX_QUEUE = 8_192;

  private final Queue<T> queue = new ConcurrentLinkedQueue<>();

  /** A queue that needs no lock takes long to count. */
  private final AtomicInteger size = new AtomicInteger();

  private final Function<List<T>, byte[]> pack;
  private final Outbox outbox;
  private final Connection connection;
  private final Thread worker;

  Batches(Signal signal, Function<List<T>, byte[]> pack, Outbox outbox, Connection connection) {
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
    int count = size.incrementAndGet();
    if (count > (isEssential ? 2 * MAX_QUEUE : MAX_QUEUE)) {
      size.decrementAndGet();
      connection.dropped();
      return;
    }
    queue.add(item);
    if (count == ENOUGH) {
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
    while (!queue.isEmpty()) {
      List<T> batch = new ArrayList<>();
      T item;
      while (batch.size() < MAX_BATCH && (item = queue.poll()) != null) {
        batch.add(item);
      }
      size.addAndGet(-batch.size());
      outbox.post(compress(pack.apply(batch)));
    }
  }

  static byte[] compress(byte[] bytes) {
    ByteArrayOutputStream compressed = new ByteArrayOutputStream(bytes.length / 4);
    try (GZIPOutputStream out = new Fast(compressed)) {
      out.write(bytes);
    } catch (IOException impossible) {
      throw new UncheckedIOException(impossible);
    }
    return compressed.toByteArray();
  }

  /** Takes a third of the time of the usual level, for a batch that is a little larger. */
  private static final class Fast extends GZIPOutputStream {
    Fast(ByteArrayOutputStream out) throws IOException {
      super(out, 8_192);
      def.setLevel(Deflater.BEST_SPEED);
    }
  }
}
