package chat;

import graphql.execution.instrumentation.Instrumentation;
import graphql.execution.instrumentation.SimplePerformantInstrumentation;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.stereotype.Component;

/** Rooms with messages, over GraphQL and WebSockets. It keeps them in Redis. */
@SpringBootApplication
public class ChatApp {

  @Bean
  Instrumentation ownInstrumentation() {
    return new SimplePerformantInstrumentation();
  }

  /** Needs the only one that the app has. */
  @Component
  record Rules(Instrumentation instrumentation) {}
}
