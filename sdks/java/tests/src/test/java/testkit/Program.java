package testkit;

import java.io.BufferedReader;
import java.io.File;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/** An app in a process of its own. */
public final class Program implements AutoCloseable {

  private static final Pattern LISTENING = Pattern.compile("Listening on (\\d+)");

  private final Process process;
  private final StringBuffer output = new StringBuffer();
  private final CountDownLatch hasAllOutput = new CountDownLatch(1);

  /** The libraries of an app that only has the web starter, without their versions. */
  private static final Pattern BASICS =
      Pattern.compile(
          "test-classes|vittas-spring-boot-starter"
              + "|(logback|jackson|micrometer|opentelemetry|tomcat|jetty)-.+"
              + "|slf4j-api|snakeyaml|jspecify|commons-logging"
              // Jetty does not start without the last one when its WebSockets are there
              + "|jakarta\\.(annotation|servlet|websocket(-client)?)-api"
              + "|spring-(core|jcl|beans|context|expression|aop|web|webmvc)"
              + "|spring-boot(-(autoconfigure|jackson|http-converter|servlet|webmvc|web-server|tomcat"
              + "|jetty))?");

  /**
   * @param settings such as {@code --server.port=0}
   */
  public Program(Class<?> app, String... settings) {
    this(List.of("-cp", libraries()), app, settings);
  }

  /** Runs an app that the Java agent of OpenTelemetry measures too. */
  public static Program withAgent(Collector own, Class<?> app, String... settings) {
    return new Program(
        List.of(
            "-javaagent:" + System.getProperty("agent"),
            "-Dotel.exporter.otlp.endpoint=" + own.address(),
            "-Dotel.bsp.schedule.delay=100",
            "-Dotel.metrics.exporter=none",
            "-Dotel.logs.exporter=none",
            "-cp",
            libraries()),
        app,
        settings);
  }

  /** Runs an app that has none of the libraries that the SDK also knows. */
  public static Program withBasicsOnly(Class<?> app, String... settings) {
    String basics =
        Stream.of(libraries().split(File.pathSeparator))
            .filter(path ->
                BASICS
                    .matcher(new File(path).getName().replaceFirst("-\\d[^-]*(-alpha)?\\.jar$", ""))
                    .matches())
            .collect(Collectors.joining(File.pathSeparator));
    return new Program(List.of("-cp", basics), app, settings);
  }

  private static String libraries() {
    return System.getProperty("surefire.test.class.path", System.getProperty("java.class.path"));
  }

  private Program(List<String> options, Class<?> app, String... settings) {
    List<String> command =
        new ArrayList<>(
            List.of(System.getProperty("java.home") + "/bin/java", "-XX:TieredStopAtLevel=1"));
    command.addAll(options);
    command.addAll(
        List.of(
            app.getName(),
            "--server.port=0",
            "--spring.main.banner-mode=off",
            "--" + Apps.WITHOUT_LOGIN));
    command.addAll(List.of(settings));
    try {
      process = new ProcessBuilder(command).redirectErrorStream(true).start();
    } catch (IOException thrown) {
      throw new IllegalStateException(thrown);
    }
    Thread reader = new Thread(this::read, "output of " + app.getSimpleName());
    reader.setDaemon(true);
    reader.start();
  }

  private void read() {
    try (BufferedReader lines = process.inputReader()) {
      lines.lines().forEach(line -> output.append(line).append('\n'));
    } catch (IOException | UncheckedIOException closed) {
      // It has ended
    } finally {
      hasAllOutput.countDown();
    }
  }

  public String output() {
    return output.toString();
  }

  /** How often the app printed a line with this text. */
  public long count(String text) {
    return output().lines().filter(line -> line.contains(text)).count();
  }

  /** Waits until the app gets requests. */
  public Client client() {
    return new Client("http://localhost:" + waitFor(LISTENING).group(1));
  }

  /** Waits until the app has printed something. */
  public Matcher waitFor(Pattern text) {
    long deadline = System.nanoTime() + 60_000_000_000L;
    while (System.nanoTime() < deadline) {
      Matcher found = text.matcher(output);
      if (found.find()) {
        return found;
      }
      if (hasAllOutput.getCount() == 0) {
        break;
      }
      pause();
    }
    throw new AssertionError("It never printed \"" + text + "\", only:\n" + output);
  }

  /** Waits until the app has ended by itself, and gives its exit code. */
  public int exitCode() {
    try {
      if (!process.waitFor(60, TimeUnit.SECONDS)) {
        throw new AssertionError("It still runs:\n" + output);
      }
      hasAllOutput.await();
      return process.exitValue();
    } catch (InterruptedException stopped) {
      throw new IllegalStateException(stopped);
    }
  }

  /** Asks the app to end, as Docker does. */
  public int stop() {
    process.destroy();
    return exitCode();
  }

  private static void pause() {
    try {
      Thread.sleep(20);
    } catch (InterruptedException stopped) {
      throw new IllegalStateException(stopped);
    }
  }

  @Override
  public void close() {
    process.destroyForcibly();
  }
}
