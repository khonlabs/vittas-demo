package io.github.khonlabs.vittas.internal.socket;

import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.spring.Fields;
import java.util.List;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.web.socket.config.annotation.DelegatingWebSocketConfiguration;
import org.springframework.web.socket.config.annotation.DelegatingWebSocketMessageBrokerConfiguration;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketMessageBrokerConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketTransportRegistration;

/** Finds where the app says which handler a WebSocket has, before Spring asks for it. */
final class SocketSteps implements BeanPostProcessor {

  @Override
  @SuppressWarnings("unchecked") // The type of the field
  public Object postProcessBeforeInitialization(Object bean, String name) {
    if (bean instanceof DelegatingWebSocketConfiguration sockets) {
      Safely.run(() -> {
        List<WebSocketConfigurer> configurers = Fields.read(sockets, "configurers", List.class);
        if (configurers != null) {
          configurers.replaceAll(SocketJobs::new);
        }
      });
    }
    if (bean instanceof DelegatingWebSocketMessageBrokerConfiguration stomp) {
      Safely.run(() -> {
        List<WebSocketMessageBrokerConfigurer> configurers =
            Fields.read(stomp, "configurers", List.class);
        if (configurers != null) {
          configurers.add(new WatchedStomp());
        }
      });
    }
    return bean;
  }

  /** The handler of STOMP gets its decorators from here. */
  private record WatchedStomp() implements WebSocketMessageBrokerConfigurer {

    @Override
    public void configureWebSocketTransport(WebSocketTransportRegistration registry) {
      registry.addDecoratorFactory(WatchedHandler::new);
    }
  }
}
