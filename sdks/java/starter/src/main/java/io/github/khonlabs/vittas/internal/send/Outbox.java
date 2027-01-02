package io.github.khonlabs.vittas.internal.send;

import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.Threads;
import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.SpanContext;
import io.opentelemetry.api.trace.TraceFlags;
import io.opentelemetry.api.trace.TraceState;
import io.opentelemetry.context.Context;
import io.opentelemetry.context.Scope;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;
import java.util.zip.Deflater;
import java.util.zip.GZIPOutputStream;

/**
 * Batches of one kind of data on their way to Vittas, one after the other on a thread of its own. A
 * batch waits here until Vittas has it, so a restart of Vittas loses nothing. Sending a batch twice
 * is safe, because Vittas knows the bytes that it already has.
 */
final class Outbox {

  /**
   * Enough for about 200,000 steps, because they are compressed. Dropping new data is better than
   * using memory without end.
   */
  private static final int MAX_WAITING_BYTES = 16 * 1024 * 1024;

  /** Vittas takes at most 16 MB at a time, before they are compressed. */
  private static final int MAX_BODY_BYTES = 4 * 1024 * 1024;

  static final Duration TIMEOUT = Duration.ofSeconds(5);

  /**
   * Most restarts of Vittas take a moment. Later tries come less often, but an app still notices
   * soon that it is back.
   */
  private static final long FIRST_REST = 1_000;

  private static final long LONGEST_REST = 5_000;

  /** A proxy that limits requests can ask for a longer rest, but not for one without end. */
  private static final long LONGEST_ASKED_REST = 60_000;

  /**
   * The Java agent of OpenTelemetry measures every request of the process, and would show those of
   * the SDK among the ones of the app. It records nothing below a request that nobody records.
   */
  private static final Context UNRECORDED =
      Context.root()
          .with(
              Span.wrap(
                  SpanContext.create(
                      "0".repeat(31) + "1",
                      "0".repeat(15) + "1",
                      TraceFlags.getDefault(),
                      TraceState.getDefault())));

  private final Signal signal;
  private final HttpClient client;
  private final HttpRequest.Builder request;
  private final Connection connection;

  private final Deque<byte[]> waiting = new ArrayDeque<>();
  private int waitingBytes;

  /** How often the first batch was tried in vain. */
  private int failures;

  Outbox(Signal signal, Settings settings, HttpClient client, Connection connection) {
    this.signal = signal;
    this.client = client;
    this.request =
        HttpRequest.newBuilder(settings.endpointOf(signal))
            .timeout(TIMEOUT)
            .header(Settings.API_KEY_HEADER, settings.apiKey())
            .header("Content-Type", "application/x-protobuf")
            .header("Content-Encoding", "gzip");
    this.connection = connection;
    Threads.named("vittas-send-" + signal.id()).newThread(this::work).start();
  }

  /**
   * Packs items and sends them when it is their turn. Those that are too large together go in
   * halves.
   */
  <T> void post(List<T> items, Function<List<T>, byte[]> pack) {
    byte[] body = pack.apply(items);
    if (body.length > MAX_BODY_BYTES && items.size() > 1) {
      int half = items.size() / 2;
      post(items.subList(0, half), pack);
      post(items.subList(half, items.size()), pack);
      return;
    }
    post(compress(body), items.size());
  }

  private static byte[] compress(byte[] bytes) {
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

  private synchronized void post(byte[] batch, int count) {
    if (waitingBytes + batch.length > MAX_WAITING_BYTES) {
      connection.dropped(count);
      return;
    }
    waiting.add(batch);
    waitingBytes += batch.length;
    notifyAll();
  }

  /**
   * Waits until Vittas has everything, or is known to be away.
   *
   * @param deadline of {@link System#nanoTime}
   */
  synchronized void await(long deadline) throws InterruptedException {
    while (!waiting.isEmpty() && !connection.isAway(signal)) {
      long left = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime());
      if (left <= 0) {
        return;
      }
      wait(left);
    }
  }

  private void work() {
    while (true) {
      Safely.run(() -> {
        try {
          sendFirst();
        } catch (InterruptedException unexpected) {
          // Nobody stops this thread, and the next round goes on where this one was
        }
      });
    }
  }

  private void sendFirst() throws InterruptedException {
    byte[] batch = first();
    HttpResponse<?> answer = send(batch);
    if (connection.answered(signal, answer == null ? 0 : answer.statusCode())) {
      synchronized (this) {
        // Nobody has to wait for a receiver that is away
        notifyAll();
      }
      Thread.sleep(restAfter(failures++, answer));
      return;
    }
    failures = 0;
    synchronized (this) {
      waiting.remove();
      waitingBytes -= batch.length;
      notifyAll();
    }
  }

  private synchronized byte[] first() throws InterruptedException {
    while (waiting.isEmpty()) {
      wait();
    }
    return waiting.element();
  }

  /** Gives nothing when the receiver could not be reached. */
  private HttpResponse<?> send(byte[] batch) throws InterruptedException {
    try (Scope ignored = UNRECORDED.makeCurrent()) {
      return client.send(
          request.copy().POST(HttpRequest.BodyPublishers.ofByteArray(batch)).build(),
          HttpResponse.BodyHandlers.discarding());
    } catch (InterruptedException stopped) {
      throw stopped;
    } catch (Throwable unreachable) {
      // Even without memory for a request, the next try can work
      return null;
    }
  }

  private static long restAfter(int failures, HttpResponse<?> answer) {
    long rest = Math.min(FIRST_REST << Math.min(failures, 10), LONGEST_REST);
    String asked = answer == null ? "" : answer.headers().firstValue("Retry-After").orElse("");
    // It can also be a date
    return asked.matches("\\d{1,9}")
        ? Math.max(rest, Math.min(Long.parseLong(asked) * 1_000, LONGEST_ASKED_REST))
        : rest;
  }
}
