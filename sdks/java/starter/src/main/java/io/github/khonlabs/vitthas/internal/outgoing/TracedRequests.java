package io.github.khonlabs.vitthas.internal.outgoing;

import io.github.khonlabs.vitthas.internal.core.Library;
import io.github.khonlabs.vitthas.internal.core.Outgoing;
import io.github.khonlabs.vitthas.internal.core.Propagation;
import io.github.khonlabs.vitthas.internal.core.Safely;
import io.github.khonlabs.vitthas.internal.core.Step;
import io.github.khonlabs.vitthas.internal.spring.Proxies;
import io.opentelemetry.context.Scope;
import java.io.IOException;
import java.net.URI;
import org.springframework.http.HttpMethod;
import org.springframework.http.client.ClientHttpRequest;
import org.springframework.http.client.ClientHttpRequestFactory;
import org.springframework.http.client.ClientHttpResponse;

/**
 * Makes the requests of a client. An interceptor would be simpler, but Spring keeps the whole body
 * in memory for one, and a large file may not fit.
 *
 * @param client the class that the app uses, such as {@code RestClient}
 */
record TracedRequests(ClientHttpRequestFactory factory, String client)
    implements ClientHttpRequestFactory {

  /** Gives back the same one when it is already measured. */
  static ClientHttpRequestFactory of(ClientHttpRequestFactory factory, String client) {
    return factory instanceof TracedRequests ? factory : new TracedRequests(factory, client);
  }

  @Override
  public ClientHttpRequest createRequest(URI uri, HttpMethod method) throws IOException {
    ClientHttpRequest request = factory.createRequest(uri, method);
    // Only some requests can send a body piece by piece, and Spring asks for their interface
    return Safely.get(
        () ->
            (ClientHttpRequest)
                Proxies.standIn(
                    request,
                    (standIn, called, arguments) ->
                        called.getName().equals("execute")
                            ? execute(request)
                            : Proxies.call(request, called, arguments)),
        request);
  }

  private ClientHttpResponse execute(ClientHttpRequest request) throws IOException {
    if (!Library.isMeasured()) {
      return request.execute();
    }
    Step step = Step.start(Outgoing.describe(request.getMethod().name(), request.getURI(), client));
    Safely.run(() -> Propagation.send(step, request.getHeaders()::set));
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
