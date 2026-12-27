package io.github.khonlabs.vitthas.internal.send;

import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.common.AttributesBuilder;
import io.opentelemetry.sdk.resources.Resource;
import java.lang.management.ManagementFactory;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;

/** Which app and which process the data comes from. */
final class AppResource {

  private static final String VERSION = "service.version";
  private static final String ENVIRONMENT = "deployment.environment.name";

  private AppResource() {}

  static Resource describe(String framework, Settings settings) {
    Map<String, String> values = new LinkedHashMap<>();
    String host = hostName();
    values.put("service.name", settings.applicationName());
    values.put(ENVIRONMENT, settings.environmentOfProfiles());
    // Every process counts its metrics from zero, so the receiver has to tell them apart
    values.put("service.instance.id", host + ":" + ProcessHandle.current().pid());
    values.put("host.name", host);
    values.put(
        "process.creation.time",
        Instant.ofEpochMilli(ManagementFactory.getRuntimeMXBean().getStartTime()).toString());
    values.put("process.runtime.name", "java");
    values.put("process.runtime.version", System.getProperty("java.version"));
    settings.declaredAttributes().forEach((name, value) -> set(values, name, value));
    set(values, "service.name", settings.service());
    set(values, VERSION, settings.version());
    set(values, ENVIRONMENT, settings.environment());
    set(values, "fw.name", framework);
    // Last, because finding the version can mean reading every class. Only when nobody says it.
    if (!values.containsKey(VERSION)) {
      String deployed =
          DeployedVersion.find(settings.property(), values.getOrDefault(ENVIRONMENT, ""));
      set(values, VERSION, deployed.isEmpty() ? settings.applicationVersion() : deployed);
    }
    AttributesBuilder attributes = Attributes.builder();
    values.forEach((name, value) -> {
      if (!value.isEmpty()) {
        attributes.put(name, value);
      }
    });
    return Resource.create(attributes.build());
  }

  private static void set(Map<String, String> values, String name, String value) {
    if (!value.isEmpty()) {
      values.put(name, value);
    }
  }

  private static String hostName() {
    String told = System.getenv("HOSTNAME");
    if (told != null && !told.isEmpty()) {
      return told;
    }
    try {
      return InetAddress.getLocalHost().getHostName();
    } catch (UnknownHostException unknown) {
      return "localhost";
    }
  }
}
