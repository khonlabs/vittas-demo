package io.github.khonlabs.vittas.internal.socket;

import io.github.khonlabs.vittas.internal.core.Job;
import io.github.khonlabs.vittas.internal.core.Layer;
import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.StepOptions;
import io.github.khonlabs.vittas.internal.spring.Classes;
import io.github.khonlabs.vittas.internal.spring.Fields;
import java.util.List;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.WebSocketHandler;
import org.springframework.web.socket.WebSocketMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;
import org.springframework.web.socket.handler.WebSocketHandlerDecorator;

/** Goes around the handlers that an app registers for the path of a WebSocket. */
record SocketJobs(WebSocketConfigurer app) implements WebSocketConfigurer {

  /** The app gets the registry of Spring, because it can use more of it than the interface has. */
  @Override
  public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
    app.registerWebSocketHandlers(registry);
    Safely.run(() -> {
      List<?> registrations = Fields.read(registry, "registrations", List.class);
      if (registrations != null) {
        registrations.forEach(SocketJobs::trace);
      }
    });
  }

  @SuppressWarnings("unchecked") // The type of the field
  private static void trace(Object registration) {
    MultiValueMap<WebSocketHandler, String> handlers =
        Fields.read(registration, "handlerMap", MultiValueMap.class);
    if (handlers == null) {
      return;
    }
    MultiValueMap<WebSocketHandler, String> given = new LinkedMultiValueMap<>(handlers);
    handlers.clear();
    given.forEach((handler, paths) ->
        handlers.put(
            handler instanceof Traced ? handler : new Traced(handler, String.join(", ", paths)),
            paths));
  }

  private static final class Traced extends WebSocketHandlerDecorator {

    private final StepOptions message;
    private final StepOptions opened;
    private final StepOptions closed;

    Traced(WebSocketHandler handler, String path) {
      super(handler);
      Class<?> type = getLastHandler().getClass();
      String name = Classes.nameOf(type);
      message = describe("WS " + path, type);
      opened = describe(name + ".afterConnectionEstablished", type);
      closed = describe(name + ".afterConnectionClosed", type);
    }

    private static StepOptions describe(String name, Class<?> type) {
      return Classes.inPackage(StepOptions.of(name, Layer.JOB, "WebSocketHandler"), type);
    }

    @Override
    public void handleMessage(WebSocketSession session, WebSocketMessage<?> received)
        throws Exception {
      run(message, () -> super.handleMessage(session, received));
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession session) throws Exception {
      run(opened, () -> super.afterConnectionEstablished(session));
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status)
        throws Exception {
      run(closed, () -> super.afterConnectionClosed(session, status));
    }

    private static void run(StepOptions options, Task task) throws Exception {
      Job.run(
          options,
          () -> {
            task.run();
            return null;
          });
    }
  }

  @FunctionalInterface
  private interface Task {
    void run() throws Exception;
  }
}
