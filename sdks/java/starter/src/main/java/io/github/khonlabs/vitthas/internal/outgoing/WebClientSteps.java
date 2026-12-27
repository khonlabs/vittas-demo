package io.github.khonlabs.vitthas.internal.outgoing;

import io.github.khonlabs.vitthas.internal.core.Failure;
import io.github.khonlabs.vitthas.internal.core.Library;
import io.github.khonlabs.vitthas.internal.core.Outgoing;
import io.github.khonlabs.vitthas.internal.core.Propagation;
import io.github.khonlabs.vitthas.internal.core.Step;
import java.util.List;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.web.reactive.function.client.ClientRequest;
import org.springframework.web.reactive.function.client.ClientResponse;
import org.springframework.web.reactive.function.client.ExchangeFilterFunction;
import org.springframework.web.reactive.function.client.WebClient;

/** Measures the client of WebFlux, which many apps with Spring MVC use as well. */
final class WebClientSteps implements BeanPostProcessor {

  private static final ExchangeFilterFunction FILTER =
      (request, next) -> {
        Step step =
            Library.start(
                () -> Outgoing.describe(request.method().name(), request.url(), "WebClient"));
        if (step == Step.NONE) {
          return next.exchange(request);
        }
        step.endWithEntry();
        ClientRequest sent =
            ClientRequest.from(request)
                .headers(headers -> Propagation.send(step, headers::set))
                .build();
        return next.exchange(sent)
            .map(response -> untilRead(response, step))
            .doOnError(thrown -> step.end(Failure.elsewhere(thrown)))
            .doOnCancel(step::end);
      };

  /** The body is still on its way when the answer begins. */
  private static ClientResponse untilRead(ClientResponse response, Step step) {
    Outgoing.answered(step, response.statusCode().value());
    return response.mutate().body(body -> body.doFinally(signal -> step.end())).build();
  }

  @Override
  public Object postProcessAfterInitialization(Object bean, String name) {
    if (bean instanceof WebClient client) {
      return client.mutate().filters(all -> addTo(all)).build();
    }
    if (bean instanceof WebClient.Builder builder) {
      trace(builder);
    }
    return bean;
  }

  static void trace(WebClient.Builder builder) {
    builder.filters(all -> addTo(all));
  }

  /** One that was made with a builder of Spring already has it. */
  private static void addTo(List<ExchangeFilterFunction> all) {
    if (!all.contains(FILTER)) {
      all.add(0, FILTER);
    }
  }
}
