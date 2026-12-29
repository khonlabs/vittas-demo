package testkit;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** Calls the shop as a service with a trace of its own does. */
public record Client(String address) {

  /** The span of the caller. */
  static final String CALLER = "00f067aa0ba902b7";

  /**
   * An answer, and the trace that the request belongs to.
   *
   * @param status 0 when the connection broke
   * @param size how many bytes the body has
   */
  public record Answer(
      int status, String body, int size, Map<String, List<String>> headers, String traceId) {

    public Trace trace() {
      return Collector.SHARED.trace(traceId);
    }

    public Trace traceWith(String lastStep) {
      return Collector.SHARED.traceWith(traceId, lastStep);
    }
  }

  public Answer get(String path, String... headers) {
    return send("GET", path, "", headers);
  }

  public Answer post(String path, String body, String... headers) {
    return send("POST", path, body, headers);
  }

  public Answer send(String method, String path, String body, String... headers) {
    return ask("01", method, path, body, headers);
  }

  /** Asks like a service that does not record this trace. */
  public Answer getUnrecorded(String path) {
    return ask("00", "GET", path, "");
  }

  private Answer ask(String flags, String method, String path, String body, String... headers) {
    String traceId = UUID.randomUUID().toString().replace("-", "");
    HttpRequest.Builder request =
        HttpRequest.newBuilder(URI.create(address + path))
            .method(
                method,
                body.isEmpty()
                    ? HttpRequest.BodyPublishers.noBody()
                    : HttpRequest.BodyPublishers.ofString(body))
            .header("traceparent", "00-" + traceId + "-" + CALLER + "-" + flags)
            .header("Content-Type", "application/json");
    if (headers.length > 0) {
      request.headers(headers);
    }
    try {
      // A server may close the connection after some answers, which must not disturb the next one
      HttpResponse<byte[]> response =
          HttpClient.newBuilder()
              .version(HttpClient.Version.HTTP_1_1)
              .build()
              .send(request.build(), HttpResponse.BodyHandlers.ofByteArray());
      return new Answer(
          response.statusCode(),
          new String(response.body(), StandardCharsets.UTF_8),
          response.body().length,
          response.headers().map(),
          traceId);
    } catch (IOException | InterruptedException thrown) {
      return new Answer(0, thrown.getClass().getSimpleName(), 0, Map.of(), traceId);
    }
  }
}
