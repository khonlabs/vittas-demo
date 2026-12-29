package kiosk;

import io.opentelemetry.sdk.OpenTelemetrySdk;
import org.springframework.boot.ApplicationRunner;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.core.annotation.Order;

/** This app sets up OpenTelemetry for all of Java, which only one can do. */
@Configuration
@Profile("late-telemetry")
class LateTelemetry {

  @Bean
  @Order(0)
  ApplicationRunner ownTelemetry() {
    return arguments -> {
      OpenTelemetrySdk.builder().buildAndRegisterGlobal();
      System.out.println("The app has its own");
    };
  }
}
