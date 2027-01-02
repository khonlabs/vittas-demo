package io.github.khonlabs.vittas.internal.core;

import io.github.khonlabs.vittas.internal.clean.Address;
import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.common.AttributesBuilder;
import io.opentelemetry.api.trace.StatusCode;
import io.opentelemetry.context.Context;
import io.opentelemetry.context.ContextKey;
import io.opentelemetry.context.Scope;
import java.util.Set;
import java.util.function.UnaryOperator;

/**
 * One request that the app received. It passes through many functions one after the other, and each
 * of them is a step.
 */
public final class HttpRequest {

  /** Those of HTTP, and what WebDAV and caches add. */
  private static final Set<String> METHODS =
      Set.of(
          "GET",
          "HEAD",
          "POST",
          "PUT",
          "PATCH",
          "DELETE",
          "OPTIONS",
          "TRACE",
          "CONNECT",
          "QUERY",
          "PROPFIND",
          "PROPPATCH",
          "MKCOL",
          "COPY",
          "MOVE",
          "LOCK",
          "UNLOCK",
          "REPORT",
          "SEARCH",
          "PURGE");

  private final String method;
  private final Step root;

  /** What runs now, or nothing while the framework itself works. */
  private Step current;

  /** When the headers and the first part of the body left the app, or 0 when they have not yet. */
  private volatile long headersSentAt;

  private volatile long partSentAt;

  private HttpRequest(String method, Step root) {
    this.method = method;
    this.root = root;
  }

  /**
   * What is known about a request before the app has seen it.
   *
   * @param port less than 0 when the address does not say it
   * @param size of the body, or less than 0 when it is not known
   * @param headers gives the value of a header, or nothing
   */
  public record Incoming(
      String method,
      String scheme,
      String host,
      int port,
      String path,
      long size,
      UnaryOperator<String> headers) {

    /** Anyone can make one up, and it would be a route of its own. */
    String knownMethod() {
      return METHODS.contains(method) ? method : "_OTHER";
    }

    private Attributes describe() {
      AttributesBuilder attributes =
          Attributes.builder()
              .put(Names.METHOD, knownMethod())
              .put(Names.PATH, Address.shapeOf(path))
              .put(Names.SCHEME, scheme)
              .put(Names.SERVER, host);
      if (port > 0) {
        attributes.put(Names.PORT, port);
      }
      if (size >= 0) {
        attributes.put(Names.REQUEST_SIZE, size);
      }
      return attributes.build();
    }
  }

  /**
   * What the app made of a request.
   *
   * @param route the pattern, such as {@code /orders/{id}}. Without it every ID would become its
   *     own route.
   * @param size of the body, or less than 0 when it is not known
   * @param contentType the header, which tells an answer that stays open
   * @param hasLeft the caller did not wait for the answer
   */
  public record Answer(String route, int status, long size, String contentType, boolean hasLeft) {}

  /** Starts a request, or gives nothing when the SDK does not run. */
  public static HttpRequest start(Incoming incoming) {
    if (Tracing.running() == null) {
      return null;
    }
    StepOptions options =
        StepOptions.of(incoming.knownMethod(), Layer.REQUEST, "HTTP request")
            .received()
            .with(incoming.describe());
    Step root = Step.startEntry(options, Propagation.receive(incoming.headers()));
    return new HttpRequest(incoming.knownMethod(), root);
  }

  private synchronized Step now() {
    return current == null ? root : current;
  }

  private synchronized void now(Step step) {
    current = step;
  }

  /** Makes the work of this thread belong to the request, until the scope is closed. */
  public Scope activate() {
    return new RequestContext(Context.current(), this).makeCurrent();
  }

  /** The app has let an exception escape, see {@link Aftermath}. */
  public void beginAftermath() {
    Aftermath.begin(root);
  }

  /** Starts a step of the request, which work on its threads belongs to until it ends. */
  public Step begin(StepOptions options) {
    Context context = Context.current();
    // The app can put a span of its own around some of the steps
    boolean isWithinApp = now().appSpanIn(context) != null;
    Step step = Step.start(isWithinApp ? context : root.contextIn(Context.root()), options);
    now(step == Step.NONE ? null : step);
    return step;
  }

  public void end(Step step, Throwable thrown) {
    step.end(thrown);
    synchronized (this) {
      if (current == step) {
        current = null;
      }
    }
  }

  /** Says why the request failed, for an exception that no step may have seen. */
  public void fail(Throwable thrown) {
    root.entry().fail(Failure.of(thrown));
  }

  /** The headers of the answer leave the app now. */
  public void sendHeaders() {
    if (headersSentAt == 0) {
      headersSentAt = root.now();
    }
  }

  /** A part of the body leaves the app now, and the headers with it at the latest. */
  public void sendPart() {
    if (partSentAt == 0) {
      sendHeaders();
      partSentAt = root.now();
    }
  }

  /** Whether nothing more has to be known about when the answer went out. */
  public boolean hasSentPart() {
    return partSentAt != 0;
  }

  /**
   * Ends a request whose connection goes on as a WebSocket, as soon as that is closed.
   *
   * @param handler what Spring found for the request
   * @param key the header {@code Sec-WebSocket-Key}
   */
  public void endWithConnection(Answer answer, Object handler, String key) {
    sendHeaders();
    root.entry().accept();
    OpenConnections.endWith(handler, key, () -> end(answer));
  }

  /** Ends the request, and decides about every exception inside it. */
  public void end(Answer answer) {
    Step open = now();
    if (open != root) {
      open.end();
    }
    Outcome outcome = answer.hasLeft() ? Outcome.ABANDONED : Outcome.of(answer.status());
    Failure hidden = root.entry().hiddenFailure();
    if (hidden != null && outcome == Outcome.SUCCEEDED) {
      outcome = Outcome.FAILED;
    }
    root.entry().decide(outcome);
    // After the steps, because the deepest one that failed says the most
    if (root.reported() != null) {
      root.reported().record(root, outcome);
    }
    if (hidden != null) {
      hidden.record(root, outcome);
    }
    describe(answer);
    if (outcome == Outcome.FAILED) {
      root.span().setStatus(StatusCode.ERROR);
    }
    root.finish(false);
  }

  private void describe(Answer answer) {
    OpenEnded.Sent sent = new OpenEnded.Sent(since(headersSentAt), since(partSentAt));
    Double answeredMs =
        OpenEnded.answeredMs(
            method, answer.status(), answer.contentType(), sent, root.millisecondsAt(root.now()));
    if (answeredMs != null) {
      root.describe(Names.ANSWERED_MS, answeredMs);
    }
    if (answer.route() != null) {
      if (!root.entry().isDescribed()) {
        root.rename(method + " " + answer.route());
      }
      root.describe(Names.ROUTE, answer.route());
    }
    // Nobody got the error page that the app made for a caller who was gone
    if (answer.hasLeft()) {
      return;
    }
    root.describe(Names.STATUS, (long) answer.status());
    // An answer to HEAD tells how long the body would be, and leaves it out
    long size = method.equals("HEAD") ? 0 : answer.size();
    if (size >= 0) {
      root.describe(Names.RESPONSE_SIZE, size);
    }
  }

  private Double since(long time) {
    return time == 0 ? null : root.millisecondsAt(time);
  }

  /** The steps of a request all have the same context, which knows the one that runs now. */
  private static final class RequestContext extends LayeredContext {

    private final HttpRequest request;

    RequestContext(Context parent, HttpRequest request) {
      super(parent);
      this.request = request;
    }

    @Override
    Object own(ContextKey<?> key) {
      return StepContext.ownOf(key, request.now());
    }
  }
}
