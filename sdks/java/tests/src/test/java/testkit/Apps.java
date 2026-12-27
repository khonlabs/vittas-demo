package testkit;

import java.util.ArrayList;
import java.util.List;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.core.env.Environment;

/** Starts apps with and without the SDK. */
public final class Apps {

  /**
   * Most of the apps need no password, although Spring Security is there for the tests of the bank.
   * Spring Boot 4 has other names for the same.
   */
  private static final String WITHOUT_LOGIN =
      "spring.autoconfigure.exclude="
          + "org.springframework.boot.autoconfigure.security.servlet.SecurityAutoConfiguration,"
          + "org.springframework.boot.autoconfigure.security.servlet.UserDetailsServiceAutoConfiguration,"
          + "org.springframework.boot.security.autoconfigure.SecurityAutoConfiguration,"
          + "org.springframework.boot.security.autoconfigure.UserDetailsServiceAutoConfiguration,"
          + "org.springframework.boot.security.autoconfigure.web.servlet.ServletWebSecurityAutoConfiguration";

  /** Makes an app keep what {@link #WITHOUT_LOGIN} leaves out. */
  public static final String WITH_LOGIN = "spring.autoconfigure.exclude=";

  private Apps() {}

  /** Starts an app that sends to the {@link Collector}. */
  public static ConfigurableApplicationContext measured(Class<?> app, String... properties) {
    return start(
        app,
        properties,
        "OTEL_EXPORTER_OTLP_ENDPOINT=" + Collector.SHARED.address(),
        "OTEL_EXPORTER_OTLP_HEADERS=x-vitthas-key=vtk_test",
        "vitthas.service=shop",
        "vitthas.version=1.2.3");
  }

  /** Starts the same app as if it did not have the SDK. */
  public static ConfigurableApplicationContext plain(Class<?> app, String... properties) {
    return start(app, properties, "OTEL_SDK_DISABLED=true");
  }

  private static ConfigurableApplicationContext start(
      Class<?> app, String[] properties, String... more) {
    List<String> all = new ArrayList<>(List.of(more));
    all.add(WITHOUT_LOGIN);
    all.add("server.port=0");
    all.add("spring.main.banner-mode=off");
    all.add("logging.threshold.console=off");
    all.addAll(List.of(properties));
    return new SpringApplicationBuilder(app).properties(all.toArray(String[]::new)).run();
  }

  public static Client clientOf(ConfigurableApplicationContext app) {
    Environment environment = app.getEnvironment();
    return new Client(
        "http://localhost:"
            + environment.getProperty("local.server.port")
            + environment.getProperty("server.servlet.context-path", ""));
  }
}
