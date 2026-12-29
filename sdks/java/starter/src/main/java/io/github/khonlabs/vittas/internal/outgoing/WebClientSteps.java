package io.github.khonlabs.vittas.internal.outgoing;

import io.github.khonlabs.vittas.internal.core.Failure;
import io.github.khonlabs.vittas.internal.core.Library;
import io.github.khonlabs.vittas.internal.core.Outgoing;
import io.github.khonlabs.vittas.internal.core.Propagation;
import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.Step;
import io.github.khonlabs.vittas.internal.spring.BeanReplacer;
import java.util.List;
import org.springframework.beans.factory.config.ConfigurableListableBeanFactory;
import org.springframework.web.reactive.function.client.ClientRequest;
import org.springframework.web.reactive.function.client.ClientResponse;
import org.springframework.web.reactive.function.client.ExchangeFilterFunction;
import org.springframework.web.reactive.function.client.WebClient;

/** Measures the client of WebFlux, which many apps with Spring MVC use as well. */
final class WebClientSteps extends BeanReplacer<WebClient> {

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
                .headers(headers -> Propagation.send(step, headers::getFirst, headers::set))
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

  WebClientSteps(ConfigurableListableBeanFactory beans) {
    super(WebClient.class, beans);
  }

  @Override
  protected Object replace(WebClient client, String name) {
    return client.mutate().filters(WebClientSteps::addTo).build();
  }

  @Override
  public Object postProcessBeforeInitialization(Object bean, String name) {
    if (bean instanceof WebClient.Builder builder) {
      Safely.run(() -> trace(builder));
    }
    return bean;
  }

  static void trace(WebClient.Builder builder) {
    builder.filters(WebClientSteps::addTo);
  }

  /** One that was made with a builder of Spring already has it. */
  private static void addTo(List<ExchangeFilterFunction> all) {
    if (!all.contains(FILTER)) {
      all.add(0, FILTER);
    }
  }
}
