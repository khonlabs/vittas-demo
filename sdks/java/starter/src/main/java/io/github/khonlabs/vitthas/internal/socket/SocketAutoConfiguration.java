package io.github.khonlabs.vitthas.internal.socket;

import io.github.khonlabs.vitthas.internal.spring.WhenMeasured;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnClass;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Conditional;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;

/** Measures an app with {@code @EnableWebSocket}. */
@AutoConfiguration
@Conditional(WhenMeasured.class)
@ConditionalOnClass(WebSocketConfigurer.class)
class SocketAutoConfiguration {

  @Bean(autowireCandidate = false)
  static SocketSteps vitthasSockets() {
    return new SocketSteps();
  }
}
