package io.github.khonlabs.vittas.internal.web;

import io.github.khonlabs.vittas.internal.core.Failure;
import io.github.khonlabs.vittas.internal.core.HttpRequest;
import io.github.khonlabs.vittas.internal.core.Passage;
import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.Step;
import io.github.khonlabs.vittas.internal.core.StepOptions;
import io.opentelemetry.context.Scope;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.servlet.HandlerMapping;
import org.springframework.web.util.WebUtils;

/**
 * One request and what the app made of it so far. It lives in an attribute of the request, because
 * a request can go through the filters several times and on several threads.
 */
final class Exchange {

  private static final String ATTRIBUTE = Exchange.class.getName();

  private final HttpServletRequest request;
  private final HttpRequest measured;
  private HttpServletResponse response;
  private String route;

  /** The route for files matches every path that no controller has. */
  private boolean isForFiles;

  private long written;

  /** The server makes the answer, and may not have done so yet. */
  private boolean isLeftToServer;

  private boolean hasEnded;

  /** The controller works from the end of one callback to the start of another. */
  private Step handler = Step.NONE;

  /** What the controller is, until it has ended. */
  private StepOptions handlerOptions;

  /** What the app threw, whether or not it made an answer of it. */
  private Throwable thrown;

  /** The server made the answer, because the app did not. */
  private boolean hasEscaped;

  private Exchange(HttpServletRequest request, HttpRequest measured) {
    this.request = request;
    this.measured = measured;
  }

  /** Nothing for a request that is not measured. */
  static Exchange of(ServletRequest request) {
    return request.getAttribute(ATTRIBUTE) instanceof Exchange exchange ? exchange : null;
  }

  static Exchange of(NativeWebRequest request) {
    HttpServletRequest known = request.getNativeRequest(HttpServletRequest.class);
    return known == null ? null : of(known);
  }

  static void start(HttpServletRequest request) {
    if (of(request) != null) {
      return;
    }
    String path = request.getRequestURI();
    // Tomcat keeps the ID of a session here, as in `/orders;jsessionid=1A2B`
    int parameters = path.indexOf(';');
    HttpRequest measured =
        HttpRequest.start(
            new HttpRequest.Incoming(
                request.getMethod(),
                request.getScheme(),
                request.getServerName(),
                request.getServerPort(),
                parameters < 0 ? path : path.substring(0, parameters),
                sizeOf(request),
                request::getHeader));
    if (measured != null) {
      request.setAttribute(ATTRIBUTE, new Exchange(request, measured));
    }
  }

  /** A body without a length comes in pieces, and nobody knows its size before the app read it. */
  private static long sizeOf(HttpServletRequest request) {
    boolean canComeInPieces =
        request.getHeader("Transfer-Encoding") != null
            || request.getProtocol().startsWith("HTTP/2");
    long size = request.getContentLengthLong();
    return canComeInPieces ? size : Math.max(size, 0);
  }

  /** Makes the work of this thread belong to the request. */
  Scope activate() {
    return measured.activate();
  }

  void beginAftermath() {
    measured.beginAftermath();
  }

  /** Makes the work of this thread belong to the controller, while the request itself goes on. */
  Scope activateHandler() {
    return handler == Step.NONE ? activate() : handler.activate();
  }

  Passage enter(StepOptions options, StepOptions afterwards) {
    return Passage.enter(measured, options, afterwards);
  }

  Step begin(StepOptions options) {
    return measured.begin(options);
  }

  void end(Step step, Throwable failure) {
    measured.end(step, failure);
  }

  HttpServletResponse count(HttpServletResponse given) {
    if (response == null) {
      response = given;
    }
    // Work that goes on elsewhere, on another thread or route, takes the same object along
    boolean isCounted = WebUtils.getNativeResponse(given, CountedResponse.class) != null;
    return isCounted ? given : new CountedResponse(given, this);
  }

  /** The server keeps what the app writes until its buffer is full or someone flushes it. */
  void wrote(long size) {
    written += size;
    if (!measured.hasSentPart() && written > response.getBufferSize()) {
      measured.sendPart();
    }
  }

  void flushes() {
    if (written > 0) {
      measured.sendPart();
    } else {
      measured.sendHeaders();
    }
  }

  void forgetWritten() {
    written = 0;
  }

  void leaveToServer() {
    written = 0;
    isLeftToServer = true;
  }

  boolean hasRoute() {
    return route != null;
  }

  void route(String found, boolean leadsToFiles) {
    route = found;
    isForFiles = leadsToFiles;
  }

  void beginHandler(StepOptions options) {
    // One controller can pass the request on to another one
    endHandler(null);
    handlerOptions = options;
    resumeHandler();
  }

  /** The controller only works once its last argument was read, so the last start counts. */
  void resumeHandler() {
    if (handlerOptions != null) {
      // Lazy, so that a start that does not count leaves nothing behind
      handler = begin(handlerOptions.lazy());
    }
  }

  /** Says no when the controller has already begun to work, or when none is known. */
  boolean pauseHandler() {
    if (handler == Step.NONE || !handler.discard()) {
      return false;
    }
    handler = Step.NONE;
    return true;
  }

  boolean hasHandler() {
    return handler != Step.NONE;
  }

  void endHandler(Throwable failure) {
    if (hasHandler() && !handlerOptions.isLazy()) {
      handler.keep();
    }
    end(handler, failure);
    handler = Step.NONE;
    handlerOptions = null;
  }

  void threw(Throwable failure) {
    thrown = failure;
  }

  void escaped(Throwable failure) {
    thrown = failure;
    hasEscaped = true;
  }

  boolean hasEnded() {
    return hasEnded;
  }

  /** Ends the request. The servers say so in different ways, and some say it twice. */
  void end(Routes routes) {
    if (hasEnded || response == null) {
      return;
    }
    hasEnded = true;
    // Jetty makes the page for an error only after this
    boolean isAnswered = !hasEscaped || response.isCommitted();
    int status = isAnswered ? response.getStatus() : Math.max(response.getStatus(), 500);
    boolean hasLeft = thrown != null && Failure.isDisconnected(thrown);
    if (thrown != null && (hasEscaped || status >= 500)) {
      measured.fail(thrown);
    }
    if (hasHandler()) {
      // The caller left while the controller was still working on another thread
      endHandler(null);
    }
    boolean isComplete = isAnswered && !(isLeftToServer && written == 0 && !response.isCommitted());
    boolean isSwitched = status == HttpServletResponse.SC_SWITCHING_PROTOCOLS;
    HttpRequest.Answer answer =
        new HttpRequest.Answer(
            Safely.get(() -> routeFor(status, routes), route),
            status,
            isComplete && !isSwitched ? written : -1,
            response.getContentType(),
            hasLeft);
    if (isSwitched) {
      measured.endWithConnection(
          answer,
          request.getAttribute(HandlerMapping.BEST_MATCHING_HANDLER_ATTRIBUTE),
          request.getHeader("Sec-WebSocket-Key"));
    } else {
      measured.end(answer);
    }
  }

  private String routeFor(int status, Routes routes) {
    if (status == HttpServletResponse.SC_NOT_FOUND) {
      return isForFiles ? null : route;
    }
    // A filter answered it before Spring looked for the route
    return route == null ? routes.search(request) : route;
  }
}
