package io.github.khonlabs.vittas.internal.metrics;

import io.github.khonlabs.vittas.Counter;
import io.github.khonlabs.vittas.Histogram;
import io.github.khonlabs.vittas.internal.core.Names;
import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.Step;
import io.github.khonlabs.vittas.internal.send.Sdk;
import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.common.AttributesBuilder;
import io.opentelemetry.api.metrics.DoubleCounter;
import io.opentelemetry.api.metrics.DoubleHistogram;
import io.opentelemetry.api.metrics.Meter;
import io.opentelemetry.api.metrics.ObservableDoubleMeasurement;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import java.util.function.DoubleSupplier;
import java.util.function.Function;

/**
 * Makes metrics that start to work once the SDK does. An app often has them in static fields, which
 * are set before anything else runs.
 */
public final class Instruments {

  private Instruments() {}

  public static Counter counter(String name, String unit, String description) {
    AtomicReference<DoubleCounter> made =
        make(meter ->
            meter
                .counterBuilder(name)
                .ofDoubles()
                .setUnit(unit)
                .setDescription(description)
                .build());
    return (value, attributes) ->
        measure(made, counter -> counter.add(value, read(attributes), Step.contextForSdk()));
  }

  public static Histogram histogram(String name, String unit, String description) {
    AtomicReference<DoubleHistogram> made =
        make(meter ->
            meter.histogramBuilder(name).setUnit(unit).setDescription(description).build());
    return (value, attributes) ->
        measure(made, histogram -> histogram.record(value, read(attributes), Step.contextForSdk()));
  }

  public static void gauge(String name, String unit, String description, DoubleSupplier read) {
    gauges(name, unit, description, gauge -> gauge.record(read.getAsDouble()));
  }

  /** A gauge that has several values, told apart by their attributes. */
  static void gauges(
      String name, String unit, String description, Consumer<ObservableDoubleMeasurement> read) {
    make(meter ->
        meter
            .gaugeBuilder(name)
            .setUnit(unit)
            .setDescription(description)
            .buildWithCallback(gauge -> Safely.run(() -> read.accept(gauge))));
  }

  private static <T> AtomicReference<T> make(Function<Meter, T> build) {
    AtomicReference<T> made = new AtomicReference<>();
    Sdk.whenStarted(telemetry -> made.set(build.apply(telemetry.getMeter(Names.SCOPE))));
    return made;
  }

  /**
   * OpenTelemetry sends a few of the measurements next to each total, with the step that took them.
   * The step is worth showing, however short it was.
   */
  private static <T> void measure(AtomicReference<T> made, Consumer<T> work) {
    T instrument = made.get();
    if (instrument != null) {
      Safely.run(() -> {
        work.accept(instrument);
        Step.current().keep();
      });
    }
  }

  private static Attributes read(Map<String, ?> attributes) {
    AttributesBuilder builder = Attributes.builder();
    attributes.forEach((name, value) -> builder.put(name, String.valueOf(value)));
    return builder.build();
  }
}
