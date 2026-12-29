package io.github.khonlabs.vittas.internal.spring;

import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.Uncaught;
import io.github.khonlabs.vittas.internal.logs.Log4jLines;
import io.github.khonlabs.vittas.internal.logs.LogbackLines;
import io.github.khonlabs.vittas.internal.send.DotEnv;
import io.github.khonlabs.vittas.internal.send.Sdk;
import io.github.khonlabs.vittas.internal.send.Settings;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import org.springframework.aot.AotDetector;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.context.event.ApplicationEnvironmentPreparedEvent;
import org.springframework.boot.context.event.ApplicationFailedEvent;
import org.springframework.boot.context.event.SpringApplicationEvent;
import org.springframework.boot.context.logging.LoggingApplicationListener;
import org.springframework.context.ApplicationListener;
import org.springframework.core.Ordered;
import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.util.ClassUtils;

/** Prepares the SDK as soon as the settings of the app are known, before it makes any bean. */
public final class StartListener implements ApplicationListener<SpringApplicationEvent>, Ordered {

  /** Spring Boot sets it for every test with an app. */
  private static final String IS_TEST =
      "org.springframework.boot.test.context.SpringBootTestContextBootstrapper";

  /** DevTools starts the app again and again in the same process. */
  private static final AtomicBoolean HAS_RUN = new AtomicBoolean();

  /** Right after the logger of the app is ready. */
  @Override
  public int getOrder() {
    return LoggingApplicationListener.DEFAULT_ORDER + 1;
  }

  @Override
  public void onApplicationEvent(SpringApplicationEvent event) {
    if (event instanceof ApplicationEnvironmentPreparedEvent ready) {
      Safely.run(() -> prepare(ready));
    } else if (event instanceof ApplicationFailedEvent failed && Sdk.isPrepared()) {
      Safely.run(() -> {
        Sdk.start();
        Uncaught.record("Spring Boot startup", failed.getException());
        Sdk.flush();
      });
    }
  }

  private static void prepare(ApplicationEnvironmentPreparedEvent event) {
    ConfigurableEnvironment environment = event.getEnvironment();
    Map<String, String> file = DotEnv.read(Path.of(".env"));
    Settings settings =
        new Settings(
            name -> {
              String value = environment.getProperty(name);
              return value == null ? file.get(name) : value;
            },
            List.of(environment.getActiveProfiles()));
    boolean isTest = environment.getProperty(IS_TEST, Boolean.class, false);
    if (AotDetector.useGeneratedArtifacts() && !settings.apiKey().isEmpty()) {
      Safely.warn(
          "This app starts with the code that Spring made while it was built, and that has no place"
              + " for measuring. Your app runs without sending anything");
      return;
    }
    if (!Sdk.prepare("spring", settings, isTest)) {
      return;
    }
    if (settings.sendsLogs()) {
      captureLogs();
    }
    if (HAS_RUN.compareAndSet(false, true)) {
      Uncaught.watch();
      SpringApplication.getShutdownHandlers().add(Sdk::flush);
      if (event.getSpringApplication().getWebApplicationType() == WebApplicationType.REACTIVE) {
        Safely.warn(
            "Requests to Spring WebFlux are not measured, only those to Spring MVC."
                + " Logs, metrics and background work are");
      }
    }
  }

  private static void captureLogs() {
    if (ClassUtils.isPresent("ch.qos.logback.classic.LoggerContext", null)) {
      LogbackLines.capture();
    }
    if (ClassUtils.isPresent("org.apache.logging.log4j.core.LoggerContext", null)) {
      Log4jLines.capture();
    }
  }
}
