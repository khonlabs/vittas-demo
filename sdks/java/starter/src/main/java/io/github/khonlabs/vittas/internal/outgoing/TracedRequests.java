package io.github.khonlabs.vittas.internal.outgoing;

import io.github.khonlabs.vittas.internal.core.Library;
import io.github.khonlabs.vittas.internal.core.Outgoing;
import io.github.khonlabs.vittas.internal.core.Propagation;
import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.Step;
import io.github.khonlabs.vittas.internal.spring.Proxies;
import io.opentelemetry.context.Scope;
import java.io.IOException;
import java.util.stream.Stream;
import org.aopalliance.intercept.MethodInterceptor;
import org.aopalliance.intercept.MethodInvocation;
import org.springframework.aop.framework.Advised;
import org.springframework.http.HttpHeaders;
import org.springframework.http.client.ClientHttpRequest;
import org.springframework.http.client.ClientHttpRequestFactory;
import org.springframework.http.client.ClientHttpResponse;

/**
 * Goes around what makes the requests of a client. An interceptor would be simpler, but Spring
 * keeps the whole body in memory for one, and a large file may not fit.
 *
 * @param client the class that the app uses, such as {@code RestClient}
 */
record TracedRequests(String client) implements MethodInterceptor {

  /** Gives back the same one when it is already measured, or cannot be. */
  static ClientHttpRequestFactory of(ClientHttpRequestFactory factory, String client) {
    boolean isTraced =
        factory instanceof Advised known
            && Stream.of(known.getAdvisors())
                .anyMatch(advisor -> advisor.getAdvice() instanceof TracedRequests);
    return isTraced
        ? factory
        : (ClientHttpRequestFactory) Proxies.around(factory, new TracedRequests(client));
  }

  @Override
  public Object invoke(MethodInvocation call) throws Throwable {
    Object made = call.proceed();
    return call.getMethod().getName().equals("createRequest")
            && made instanceof ClientHttpRequest request
        ? Safely.get(() -> trace(request), request)
        : made;
  }

  /** Only some requests can send a body piece by piece, and Spring asks for their interface. */
  private Object trace(ClientHttpRequest request) {
    return Proxies.standIn(
        request,
        (standIn, called, arguments) ->
            called.getName().equals("execute")
                ? execute(request)
                : Proxies.call(request, called, arguments));
  }

  private ClientHttpResponse execute(ClientHttpRequest request) throws IOException {
    Step step =
        Library.start(
            () -> Outgoing.describe(request.getMethod().name(), request.getURI(), client));
    if (step == Step.NONE) {
      return request.execute();
    }
    HttpHeaders headers = request.getHeaders();
    Safely.run(() -> Propagation.send(step, headers::getFirst, headers::set));
    try (Scope ignored = step.activate()) {
      ClientHttpResponse response = request.execute();
      Outgoing.answered(step, response.getStatusCode().value());
      return Safely.get(() -> untilClosed(response, step), response);
    } catch (Throwable thrown) {
      step.end(thrown);
      throw thrown;
    }
  }

  /** The body is still on its way when the answer begins. */
  private static ClientHttpResponse untilClosed(ClientHttpResponse response, Step step) {
    step.endWithEntry();
    return (ClientHttpResponse)
        Proxies.standIn(
            response,
            (standIn, called, arguments) -> {
              if (called.getName().equals("close")) {
                step.end();
              }
              return Proxies.call(response, called, arguments);
            });
  }
}
