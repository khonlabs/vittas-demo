package io.github.khonlabs.vittas.internal.socket;

import io.github.khonlabs.vittas.internal.core.OpenConnections;
import io.github.khonlabs.vittas.internal.core.Safely;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.WebSocketHandler;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.WebSocketHandlerDecorator;
import org.springframework.web.socket.server.support.WebSocketHttpRequestHandler;

/** Says when a WebSocket is closed, because its request lasts until then. */
class WatchedHandler extends WebSocketHandlerDecorator {

  WatchedHandler(WebSocketHandler handler) {
    super(handler);
  }

  /** Whether what answers a request hands its connection to one of these. */
  static boolean isIn(Object found) {
    if (!(found instanceof WebSocketHttpRequestHandler answering)) {
      return false;
    }
    WebSocketHandler handler = answering.getWebSocketHandler();
    while (handler instanceof WebSocketHandlerDecorator around) {
      if (around instanceof WatchedHandler) {
        return true;
      }
      handler = around.getDelegate();
    }
    return false;
  }

  @Override
  public void afterConnectionClosed(WebSocketSession session, CloseStatus status) throws Exception {
    try {
      super.afterConnectionClosed(session, status);
    } finally {
      Safely.run(() ->
          OpenConnections.closed(session.getHandshakeHeaders().getFirst("Sec-WebSocket-Key")));
    }
  }
}
