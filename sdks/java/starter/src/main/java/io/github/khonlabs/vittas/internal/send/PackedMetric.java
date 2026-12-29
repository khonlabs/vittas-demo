package io.github.khonlabs.vittas.internal.send;

import io.opentelemetry.sdk.metrics.data.AggregationTemporality;
import io.opentelemetry.sdk.metrics.data.DoubleExemplarData;
import io.opentelemetry.sdk.metrics.data.DoublePointData;
import io.opentelemetry.sdk.metrics.data.ExemplarData;
import io.opentelemetry.sdk.metrics.data.ExponentialHistogramBuckets;
import io.opentelemetry.sdk.metrics.data.ExponentialHistogramPointData;
import io.opentelemetry.sdk.metrics.data.LongExemplarData;
import io.opentelemetry.sdk.metrics.data.LongPointData;
import io.opentelemetry.sdk.metrics.data.MetricData;
import io.opentelemetry.sdk.metrics.data.PointData;
import io.opentelemetry.sdk.metrics.data.SumData;
import java.util.List;

/** Writes one metric with all its values. */
final class PackedMetric {

  private PackedMetric() {}

  static void write(Protobuf out, MetricData metric) {
    out.text(1, metric.getName());
    out.text(2, metric.getDescription());
    out.text(3, metric.getUnit());
    switch (metric.getType()) {
      case LONG_GAUGE, DOUBLE_GAUGE -> out.message(5, () -> numbers(out, metric));
      case LONG_SUM ->
          out.message(
              7,
              () -> {
                numbers(out, metric);
                total(out, metric.getLongSumData());
              });
      case DOUBLE_SUM ->
          out.message(
              7,
              () -> {
                numbers(out, metric);
                total(out, metric.getDoubleSumData());
              });
      case EXPONENTIAL_HISTOGRAM ->
          out.message(
              10,
              () -> {
                metric
                    .getExponentialHistogramData()
                    .getPoints()
                    .forEach(point -> out.message(1, () -> histogram(out, point)));
                out.number(
                    2, idOf(metric.getExponentialHistogramData().getAggregationTemporality()));
              });
      // The SDK asks for no other kind
      default -> throw new IllegalStateException("Unexpected metric " + metric.getType());
    }
  }

  private static void total(Protobuf out, SumData<?> sum) {
    out.number(2, idOf(sum.getAggregationTemporality()));
    out.number(3, sum.isMonotonic() ? 1 : 0);
  }

  private static int idOf(AggregationTemporality temporality) {
    return temporality == AggregationTemporality.DELTA ? 1 : 2;
  }

  private static void numbers(Protobuf out, MetricData metric) {
    metric.getData().getPoints().forEach(point -> out.message(1, () -> number(out, point)));
  }

  private static void number(Protobuf out, PointData point) {
    out.fixed(2, point.getStartEpochNanos());
    out.fixed(3, point.getEpochNanos());
    if (point instanceof LongPointData whole) {
      out.fixed(6, whole.getValue());
    } else if (point instanceof DoublePointData real) {
      out.real(4, real.getValue());
    }
    exemplars(out, 5, point.getExemplars());
    Otlp.attributes(out, 7, point.getAttributes());
  }

  private static void histogram(Protobuf out, ExponentialHistogramPointData point) {
    Otlp.attributes(out, 1, point.getAttributes());
    out.fixed(2, point.getStartEpochNanos());
    out.fixed(3, point.getEpochNanos());
    out.fixed(4, point.getCount());
    out.real(5, point.getSum());
    out.signed(6, point.getScale());
    out.fixed(7, point.getZeroCount());
    out.message(8, () -> buckets(out, point.getPositiveBuckets()));
    out.message(9, () -> buckets(out, point.getNegativeBuckets()));
    exemplars(out, 11, point.getExemplars());
    if (point.hasMin()) {
      out.real(12, point.getMin());
    }
    if (point.hasMax()) {
      out.real(13, point.getMax());
    }
  }

  private static void buckets(Protobuf out, ExponentialHistogramBuckets buckets) {
    out.signed(1, buckets.getOffset());
    out.numbers(2, buckets.getBucketCounts());
  }

  private static void exemplars(Protobuf out, int field, List<? extends ExemplarData> exemplars) {
    for (ExemplarData exemplar : exemplars) {
      out.message(
          field,
          () -> {
            out.fixed(2, exemplar.getEpochNanos());
            if (exemplar instanceof LongExemplarData whole) {
              out.fixed(6, whole.getValue());
            } else if (exemplar instanceof DoubleExemplarData real) {
              out.real(3, real.getValue());
            }
            Otlp.ids(out, 5, 4, exemplar.getSpanContext());
            Otlp.attributes(out, 7, exemplar.getFilteredAttributes());
          });
    }
  }
}
