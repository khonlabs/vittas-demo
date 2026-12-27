package io.github.khonlabs.vitthas.internal.send;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Locale;
import java.util.Properties;
import java.util.function.UnaryOperator;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import java.util.zip.CRC32;
import java.util.zip.ZipFile;

/**
 * What a deploy runs: the commit, or an ID made from the classes of the app when there is no commit
 * to find. Few apps raise their own version every time, so either says more about what changed.
 */
final class DeployedVersion {

  /** Where a host tells the app which commit it runs. */
  private static final List<String> COMMIT_VARIABLES =
      List.of(
          "SOURCE_COMMIT", // Coolify
          "RAILWAY_GIT_COMMIT_SHA",
          "RENDER_GIT_COMMIT",
          "HEROKU_BUILD_COMMIT",
          "HEROKU_SLUG_COMMIT");

  /** A host may also say something like {@code HEAD}, which is the same after every deploy. */
  private static final Pattern COMMIT = Pattern.compile("[\\da-f]{7,64}", Pattern.CASE_INSENSITIVE);

  /** As long as GitHub and {@code git log --oneline} show it. */
  private static final int SHORT = 7;

  private DeployedVersion() {}

  static String find(UnaryOperator<String> variable, String environment) {
    for (String name : COMMIT_VARIABLES) {
      String value = variable.apply(name);
      if (value != null && COMMIT.matcher(value).matches()) {
        return value.substring(0, SHORT);
      }
    }
    // Every change on a developer's machine would look like a deploy
    if (!isDeployed(environment)) {
      return "";
    }
    String built = builtFrom();
    return built.isEmpty() ? hashOfClasses(System.getProperty("java.class.path", "")) : built;
  }

  private static boolean isDeployed(String environment) {
    return switch (environment.toLowerCase(Locale.ROOT)) {
      case "production", "prod" -> true;
      case "development", "dev", "local", "test" -> false;
      // Docker and Podman
      default ->
          Files.exists(Path.of("/.dockerenv")) || Files.exists(Path.of("/run/.containerenv"));
    };
  }

  /** The plugins for Maven and Gradle that Spring Boot recommends write the commit into a file. */
  private static String builtFrom() {
    ClassLoader loader = Thread.currentThread().getContextClassLoader();
    try (InputStream file = loader.getResourceAsStream("git.properties")) {
      if (file == null) {
        return "";
      }
      Properties git = new Properties();
      git.load(file);
      return Stream.of("git.commit.id", "git.commit.id.full", "git.commit.id.abbrev")
          .map(name -> git.getProperty(name, ""))
          .filter(value -> COMMIT.matcher(value).matches())
          .map(value -> value.substring(0, SHORT))
          .findFirst()
          .orElse("");
    } catch (IOException | IllegalArgumentException unreadable) {
      return "";
    }
  }

  /** The same classes give the same ID, also when they were built at another time. */
  static String hashOfClasses(String classPath) {
    CRC32 hash = new CRC32();
    String[] entries = classPath.split(File.pathSeparator);
    try {
      for (String entry : entries) {
        Path path = Path.of(entry);
        if (Files.isDirectory(path)) {
          addFolder(hash, path);
        } else if (entries.length == 1 && Files.isRegularFile(path)) {
          addJar(hash, path);
        } else if (Files.isRegularFile(path)) {
          // A library, whose name has its version
          add(hash, path.getFileName() + ":" + Files.size(path));
        }
      }
    } catch (IOException | RuntimeException unreadable) {
      return "";
    }
    return hash.getValue() == 0
        ? ""
        : String.format("build %08x", hash.getValue()).substring(0, 13);
  }

  private static void add(CRC32 hash, String text) {
    hash.update(text.getBytes(StandardCharsets.UTF_8));
  }

  private static void addFolder(CRC32 hash, Path folder) throws IOException {
    try (Stream<Path> files = Files.walk(folder)) {
      for (Path file : files.filter(Files::isRegularFile).sorted().toList()) {
        add(hash, folder.relativize(file).toString());
        if (file.toString().endsWith(".jar")) {
          add(hash, String.valueOf(Files.size(file)));
        } else {
          hash.update(Files.readAllBytes(file));
        }
      }
    }
  }

  /** A jar knows the hash of each file in it, so nothing has to be unpacked. */
  private static void addJar(CRC32 hash, Path jar) throws IOException {
    try (ZipFile zip = new ZipFile(jar.toFile())) {
      zip.stream()
          .map(entry -> entry.getName() + ":" + entry.getCrc())
          .sorted()
          .forEach(entry -> add(hash, entry));
    }
  }
}
