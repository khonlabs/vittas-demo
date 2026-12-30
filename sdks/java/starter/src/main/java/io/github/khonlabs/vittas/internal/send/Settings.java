package io.github.khonlabs.vittas.internal.send;

import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.function.UnaryOperator;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * What an app says about itself and where its data goes. Every value can come from a property such
 * as {@code vittas.service} or from a standard variable of OpenTelemetry, so an app with the
 * variables of the Connect page needs no properties.
 *
 * <p>{@code property} gives the value of one, or nothing.
 */
public record Settings(UnaryOperator<String> property, List<String> profiles) {

  /** The header that carries the key of the project. */
  static final String API_KEY_HEADER = "x-vittas-key";

  private static final String DEFAULT_ENDPOINT = "http://localhost:4318";

  /** The end of an address that someone copied with the path of one kind of data. */
  private static final Pattern SIGNAL_PATH = Pattern.compile("/(?:v1/(?:traces|logs|metrics)/?)?$");

  /** Profiles that say where the app runs. Others say what it uses, such as {@code postgres}. */
  private static final Pattern ENVIRONMENT =
      Pattern.compile(
          "prod(?:uction)?|stag(?:e|ing)|uat|qa|preview|sandbox|test|dev(?:elopment)?|local",
          Pattern.CASE_INSENSITIVE);

  private String first(String... names) {
    return Stream.of(names)
        .map(property)
        .filter(value -> value != null && !value.isBlank())
        // A file with a secret often ends with an empty line
        .map(String::strip)
        .findFirst()
        .orElse("");
  }

  private boolean isOff(String own, String exporter) {
    return first(own).equalsIgnoreCase("false") || first(exporter).equalsIgnoreCase("none");
  }

  boolean isDisabled() {
    return first("OTEL_SDK_DISABLED").equalsIgnoreCase("true");
  }

  public boolean sendsLogs() {
    return !isOff("vittas.logs", "OTEL_LOGS_EXPORTER");
  }

  boolean sendsMetrics() {
    return !isOff("vittas.metrics", "OTEL_METRICS_EXPORTER");
  }

  /** The full address for one kind of data, from a base address or one that already has a path. */
  URI endpointOf(Signal signal) {
    String own = first("OTEL_EXPORTER_OTLP_" + signal.name() + "_ENDPOINT");
    if (first("vittas.endpoint").isEmpty() && !own.isEmpty()) {
      return checked(own);
    }
    String given =
        first(
            "vittas.endpoint", "OTEL_EXPORTER_OTLP_ENDPOINT", "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT");
    String base = given.isEmpty() ? DEFAULT_ENDPOINT : given;
    return checked(SIGNAL_PATH.matcher(base).replaceFirst("") + "/v1/" + signal.id());
  }

  private static URI checked(String address) {
    URI uri = URI.create(address);
    if (uri.getHost() == null && String.valueOf(uri.getAuthority()).contains("_")) {
      throw new IllegalArgumentException(
          "Java can't reach a host with an underscore in its name, as in \"" + address + "\"");
    }
    if (uri.getHost() == null) {
      throw new IllegalArgumentException(
          "\"" + address + "\" is not an address, such as " + DEFAULT_ENDPOINT);
    }
    return uri;
  }

  /** Empty when the app has none. */
  public String apiKey() {
    String own = first("vittas.api-key");
    if (!own.isEmpty()) {
      return own;
    }
    String headers = first("OTEL_EXPORTER_OTLP_HEADERS", "OTEL_EXPORTER_OTLP_TRACES_HEADERS");
    return pairsOf(headers).getOrDefault(API_KEY_HEADER, "");
  }

  /** Never says what is wrong with it, because that would show it. */
  void checkApiKey() {
    if (!apiKey().chars().allMatch(letter -> letter > ' ' && letter <= '~')) {
      throw new IllegalArgumentException(
          "The API key has a space or another sign in it that no key has."
              + " Copy it again from the Connect page");
    }
  }

  /** Reads the format of OpenTelemetry, as in {@code service.version=1.2.0,team=shop}. */
  private static Map<String, String> pairsOf(String text) {
    Map<String, String> pairs = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
    for (String pair : text.split(",")) {
      int middle = pair.indexOf('=');
      if (middle > 0) {
        pairs.put(pair.substring(0, middle).trim(), decode(pair.substring(middle + 1).trim()));
      }
    }
    return pairs;
  }

  private static String decode(String value) {
    try {
      // In a form, a plus is a space
      return URLDecoder.decode(value.replace("+", "%2B"), StandardCharsets.UTF_8);
    } catch (IllegalArgumentException notEncoded) {
      return value;
    }
  }

  /** What the app says about itself in the variables of OpenTelemetry. */
  Map<String, String> declaredAttributes() {
    return pairsOf(first("OTEL_RESOURCE_ATTRIBUTES"));
  }

  String service() {
    return first("vittas.service", "OTEL_SERVICE_NAME");
  }

  String applicationName() {
    return first("spring.application.name");
  }

  /** Spring Boot reads it from the jar, and it is the version in the build file. */
  String applicationVersion() {
    return first("spring.application.version");
  }

  String version() {
    return first("vittas.version");
  }

  String environment() {
    return first("vittas.environment");
  }

  String environmentOfProfiles() {
    return profiles.stream()
        .filter(profile -> ENVIRONMENT.matcher(profile).matches())
        .findFirst()
        .orElse("");
  }
}
