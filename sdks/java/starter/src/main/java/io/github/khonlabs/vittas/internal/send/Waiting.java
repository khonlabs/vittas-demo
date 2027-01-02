package io.github.khonlabs.vittas.internal.send;

import java.util.ArrayList;
import java.util.List;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.ToIntFunction;

/**
 * What the threads of the app have measured and nobody has packed yet. It has an end, because an
 * app can measure faster than one thread can pack.
 */
final class Waiting<T> {

  /**
   * So many go together. Sending costs more than packing, so an app that is busy should not do it
   * more often than this.
   */
  private static final int BATCH = 2_048;

  /** The same for about how many letters they have. */
  private static final int BATCH_WEIGHT = 2_000_000;

  /** Above this, new items are dropped. */
  private static final int MAX = 8_192;

  private static final int MAX_WEIGHT = 32 * 1024 * 1024;

  private record Item<T>(T item, int weight) {}

  private final Queue<Item<T>> queue = new ConcurrentLinkedQueue<>();

  /** A queue that needs no lock takes long to count. */
  private final AtomicInteger size = new AtomicInteger();

  private final AtomicLong weight = new AtomicLong();
  private final ToIntFunction<T> weigh;

  /**
   * @param weigh about how many letters an item keeps in memory
   */
  Waiting(ToIntFunction<T> weigh) {
    this.weigh = weigh;
  }

  /**
   * Says no when there is no room.
   *
   * @param isEssential there is still room for it when there is none for the others
   */
  boolean add(T item, boolean isEssential) {
    int share = isEssential ? 2 : 1;
    // Several threads can pass this together, so it can be a little more
    if (size.get() >= share * MAX || weight.get() >= (long) share * MAX_WEIGHT) {
      return false;
    }
    int letters = weigh.applyAsInt(item);
    size.incrementAndGet();
    weight.addAndGet(letters);
    queue.add(new Item<>(item, letters));
    return true;
  }

  /** There is no reason to wait for more. */
  boolean isBatch() {
    return size.get() >= BATCH || weight.get() >= BATCH_WEIGHT;
  }

  /** The oldest ones that go together, or nothing. */
  List<T> take() {
    List<T> batch = new ArrayList<>();
    int letters = 0;
    Item<T> next;
    while (batch.size() < BATCH && letters < BATCH_WEIGHT && (next = queue.poll()) != null) {
      batch.add(next.item);
      letters += next.weight;
    }
    size.addAndGet(-batch.size());
    weight.addAndGet(-letters);
    return batch;
  }
}
