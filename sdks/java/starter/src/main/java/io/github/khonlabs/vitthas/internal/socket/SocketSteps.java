package io.github.khonlabs.vitthas.internal.socket;

import io.github.khonlabs.vitthas.internal.core.Safely;
import io.github.khonlabs.vitthas.internal.spring.Fields;
import java.util.List;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.web.socket.config.annotation.DelegatingWebSocketConfiguration;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;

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
    return bean;
  }
}
