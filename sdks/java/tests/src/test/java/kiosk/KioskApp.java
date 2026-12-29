package kiosk;

import ch.qos.logback.classic.BasicConfigurator;
import ch.qos.logback.classic.LoggerContext;
import io.github.khonlabs.vittas.Vittas;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.core.env.Environment;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/** Runs in a process of its own, for what happens when one starts and ends. */
@SpringBootApplication
public class KioskApp {

  public static void main(String[] arguments) {
    SpringApplication.run(KioskApp.class, arguments);
  }

  @Bean
  ApplicationRunner sayWhereItListens(Environment environment) {
    return arguments ->
        Vittas.job(
            "opening",
            () ->
                System.out.println("Listening on " + environment.getProperty("local.server.port")));
  }

  @RestController
  static class KioskController {

    @GetMapping("/")
    String hello() {
      LoggerFactory.getLogger(KioskController.class).info("Somebody came by");
      return "hello";
    }

    /** What another service would hear about the trace. */
    @GetMapping("/ask")
    String ask() {
      return Vittas.headers().get("traceparent");
    }

    @GetMapping("/sold-out")
    String soldOut() {
      throw new IllegalStateException("Nothing is left");
    }

    /** Reads the settings of the log again, as Logback does by itself when their file changes. */
    @GetMapping("/new-log")
    String newLog() {
      LoggerContext log = (LoggerContext) LoggerFactory.getILoggerFactory();
      log.reset();
      new BasicConfigurator().configure(log);
      LoggerFactory.getLogger(KioskController.class).info("The old one was full");
      return "new";
    }

    /** Leaves a thread behind that nobody watches. */
    @GetMapping("/till")
    String till() {
      new Thread(
              () -> {
                throw new IllegalStateException("The till is empty");
              },
              "till")
          .start();
      return "opened";
    }
  }
}
