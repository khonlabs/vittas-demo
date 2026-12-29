package kiosk;

import io.opentelemetry.api.OpenTelemetry;
import io.opentelemetry.api.common.AttributeKey;
import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.SpanKind;
import io.opentelemetry.context.Scope;
import io.opentelemetry.exporter.otlp.http.trace.OtlpHttpSpanExporter;
import io.opentelemetry.sdk.OpenTelemetrySdk;
import io.opentelemetry.sdk.resources.Resource;
import io.opentelemetry.sdk.trace.SdkTracerProvider;
import io.opentelemetry.sdk.trace.export.BatchSpanProcessor;
import io.opentelemetry.sdk.trace.samplers.Sampler;
import jakarta.servlet.Filter;
import java.time.Duration;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.core.Ordered;

/** This app had OpenTelemetry before it got the SDK. */
@Configuration
@Profile("own-telemetry")
class OwnTelemetry {

  /** Measures each request, in the place that Spring Boot and OpenTelemetry use for it. */
  @Bean
  FilterRegistrationBean<Filter> ownRequests(OpenTelemetry telemetry) {
    Filter filter =
        (request, response, chain) -> {
          Span span =
              telemetry
                  .getTracer("own")
                  .spanBuilder("own request")
                  .setSpanKind(SpanKind.SERVER)
                  .startSpan();
          try (Scope ignored = span.makeCurrent()) {
            chain.doFilter(request, response);
          } finally {
            span.end();
          }
        };
    FilterRegistrationBean<Filter> registration = new FilterRegistrationBean<>(filter);
    registration.setOrder(Ordered.HIGHEST_PRECEDENCE + 1);
    return registration;
  }

  @Bean
  OpenTelemetry openTelemetry(
      @Value("${own.receiver}") String receiver, @Value("${own.share:1}") double share) {
    Attributes app = Attributes.of(AttributeKey.stringKey("service.name"), "set-by-the-app");
    return OpenTelemetrySdk.builder()
        .setTracerProvider(
            SdkTracerProvider.builder()
                .setSampler(Sampler.parentBased(Sampler.traceIdRatioBased(share)))
                .setResource(Resource.create(app))
                .addSpanProcessor(
                    BatchSpanProcessor.builder(
                            OtlpHttpSpanExporter.builder()
                                .setEndpoint(receiver + "/v1/traces")
                                .setCompression("gzip")
                                .build())
                        .setScheduleDelay(Duration.ofMillis(100))
                        .build())
                .build())
        .build();
  }
}
