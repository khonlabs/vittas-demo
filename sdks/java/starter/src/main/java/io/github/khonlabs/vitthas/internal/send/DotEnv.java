package io.github.khonlabs.vitthas.internal.send;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Reads the variables of OpenTelemetry from {@code .env}, where the Connect page tells people to
 * put them. Neither Java nor Spring Boot reads that file, so the rest of it is none of our
 * business.
 */
public final class DotEnv {

  private static final Pattern LINE =
      Pattern.compile("\\s*(?:export\\s+)?(OTEL_\\w+)\\s*=\\s*(.*?)\\s*");

  private DotEnv() {}

  public static Map<String, String> read(Path file) {
    Map<String, String> variables = new HashMap<>();
    try {
      for (String line : Files.readAllLines(file)) {
        Matcher found = LINE.matcher(line);
        if (found.matches()) {
          variables.put(found.group(1), found.group(2).replaceAll("^([\"'])(.*)\\1$", "$2"));
        }
      }
    } catch (IOException | SecurityException missing) {
      // Most apps get their variables from the system
    }
    return variables;
  }
}
