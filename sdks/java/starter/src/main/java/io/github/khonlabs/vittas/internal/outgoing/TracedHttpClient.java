package io.github.khonlabs.vittas.internal.outgoing;

import io.github.khonlabs.vittas.internal.core.Failure;
import io.github.khonlabs.vittas.internal.core.Library;
import io.github.khonlabs.vittas.internal.core.Outgoing;
import io.github.khonlabs.vittas.internal.core.Propagation;
import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.Step;
import io.opentelemetry.context.Scope;
import java.io.IOException;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.net.Authenticator;
import java.net.CookieHandler;
import java.net.ProxySelector;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpResponse.BodyHandler;
import java.net.http.HttpResponse.PushPromiseHandler;
import java.net.http.WebSocket;
import java.time.Duration;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.function.Function;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLParameters;
import org.springframework.util.ReflectionUtils;

/** The HTTP client of Java, with a step for each request. */
public final class TracedHttpClient extends HttpClient {

  private final HttpClient client;

  private TracedHttpClient(HttpClient client) {
    this.client = client;
  }

  public static HttpClient of(HttpClient client) {
    return client instanceof TracedHttpClient ? client : new TracedHttpClient(client);
  }

  @Override
  public <T> HttpResponse<T> send(HttpRequest request, BodyHandler<T> handler)
      throws IOException, InterruptedException {
    Step step = start(request);
    if (step == Step.NONE) {
      return client.send(request, handler);
    }
    try (Scope ignored = step.activate()) {
      HttpResponse<T> response = client.send(continuing(request, step), handler);
      Outgoing.answered(step, response.statusCode());
      step.end();
      return response;
    } catch (Throwable thrown) {
      step.end(thrown);
      throw thrown;
    }
  }

  @Override
  public <T> CompletableFuture<HttpResponse<T>> sendAsync(
      HttpRequest request, BodyHandler<T> handler) {
    return measure(request, sent -> client.sendAsync(sent, handler));
  }

  @Override
  public <T> CompletableFuture<HttpResponse<T>> sendAsync(
      HttpRequest request, BodyHandler<T> handler, PushPromiseHandler<T> pushed) {
    return measure(request, sent -> client.sendAsync(sent, handler, pushed));
  }

  private static <T> CompletableFuture<HttpResponse<T>> measure(
      HttpRequest request, Function<HttpRequest, CompletableFuture<HttpResponse<T>>> send) {
    Step step = start(request);
    if (step == Step.NONE) {
      return send.apply(request);
    }
    step.endWithEntry();
    CompletableFuture<HttpResponse<T>> answer = send.apply(continuing(request, step));
    // The app gets the first one, because canceling it has to reach the request
    answer.whenComplete((response, thrown) -> {
      if (response != null) {
        Outgoing.answered(step, response.statusCode());
      }
      step.end(thrown == null ? null : Failure.elsewhere(thrown));
    });
    return answer;
  }

  private static Step start(HttpRequest request) {
    return Library.start(() -> Outgoing.describe(request.method(), request.uri(), "HttpClient"));
  }

  private static HttpRequest continuing(HttpRequest request, Step step) {
    return Safely.get(
        () -> {
          HttpRequest.Builder copy = HttpRequest.newBuilder(request, (name, value) -> true);
          Propagation.send(
              step, name -> request.headers().firstValue(name).orElse(null), copy::setHeader);
          return copy.build();
        },
        request);
  }

  @Override
  public Optional<CookieHandler> cookieHandler() {
    return client.cookieHandler();
  }

  @Override
  public Optional<Duration> connectTimeout() {
    return client.connectTimeout();
  }

  @Override
  public Redirect followRedirects() {
    return client.followRedirects();
  }

  @Override
  public Optional<ProxySelector> proxy() {
    return client.proxy();
  }

  @Override
  public SSLContext sslContext() {
    return client.sslContext();
  }

  @Override
  public SSLParameters sslParameters() {
    return client.sslParameters();
  }

  @Override
  public Optional<Authenticator> authenticator() {
    return client.authenticator();
  }

  @Override
  public Version version() {
    return client.version();
  }

  @Override
  public Optional<Executor> executor() {
    return client.executor();
  }

  @Override
  public WebSocket.Builder newWebSocketBuilder() {
    return client.newWebSocketBuilder();
  }

  // Java 21 added these. The SDK is made for Java 17, so they cannot say that they override
  // something, but they do.

  public void shutdown() {
    call("shutdown");
  }

  public void shutdownNow() {
    call("shutdownNow");
  }

  public boolean isTerminated() {
    return (boolean) call("isTerminated");
  }

  public boolean awaitTermination(Duration duration) throws InterruptedException {
    Method method =
        ReflectionUtils.findMethod(HttpClient.class, "awaitTermination", Duration.class);
    try {
      return (boolean) method.invoke(client, duration);
    } catch (InvocationTargetException thrown) {
      if (thrown.getCause() instanceof InterruptedException stopped) {
        throw stopped;
      }
      throw new IllegalStateException(thrown.getCause());
    } catch (IllegalAccessException impossible) {
      throw new IllegalStateException(impossible);
    }
  }

  private Object call(String name) {
    return ReflectionUtils.invokeMethod(ReflectionUtils.findMethod(HttpClient.class, name), client);
  }
}
