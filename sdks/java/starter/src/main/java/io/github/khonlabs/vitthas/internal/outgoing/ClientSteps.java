package io.github.khonlabs.vitthas.internal.outgoing;

import io.github.khonlabs.vitthas.internal.core.Safely;
import io.github.khonlabs.vitthas.internal.spring.Fields;
import io.github.khonlabs.vitthas.internal.spring.Proxies;
import java.lang.reflect.Array;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.List;
import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.http.client.ClientHttpRequestFactory;
import org.springframework.util.ReflectionUtils;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestTemplate;

/** Measures the clients of Spring MVC, and those that the app makes with a builder of Spring. */
final class ClientSteps implements BeanPostProcessor, SmartInitializingSingleton {

  /** The app can still change them while it starts, and then has to find what it put there. */
  private List<RestTemplate> waiting = new ArrayList<>();

  @Override
  public Object postProcessAfterInitialization(Object bean, String name) {
    return Safely.get(
        () -> {
          if (bean instanceof RestClient client) {
            return trace(client);
          }
          if (bean instanceof RestClient.Builder builder) {
            return trace(builder);
          }
          if (bean instanceof RestTemplate template) {
            trace(template);
          }
          return bean.getClass().getSimpleName().equals("RestTemplateBuilder") ? trace(bean) : bean;
        },
        bean);
  }

  @Override
  public void afterSingletonsInstantiated() {
    List<RestTemplate> ready;
    synchronized (this) {
      ready = waiting;
      waiting = null;
    }
    ready.forEach(this::trace);
  }

  private void trace(RestTemplate template) {
    synchronized (this) {
      if (waiting != null) {
        waiting.add(template);
        return;
      }
    }
    ClientHttpRequestFactory factory =
        Fields.read(template, "requestFactory", ClientHttpRequestFactory.class);
    if (factory != null) {
      template.setRequestFactory(TracedRequests.of(factory, "RestTemplate"));
    }
  }

  private static RestClient trace(RestClient client) {
    ClientHttpRequestFactory factory =
        Fields.read(client, "clientRequestFactory", ClientHttpRequestFactory.class);
    return factory == null || factory instanceof TracedRequests
        ? client
        : client.mutate().requestFactory(TracedRequests.of(factory, "RestClient")).build();
  }

  /** For a builder that nobody changes any more. */
  static void traceNow(RestClient.Builder builder) {
    ClientHttpRequestFactory factory =
        Fields.read(builder, "requestFactory", ClientHttpRequestFactory.class);
    if (factory != null) {
      builder.requestFactory(TracedRequests.of(factory, "RestClient"));
    }
  }

  /** The app can choose how requests are made up to the last moment, which is {@code build()}. */
  private static RestClient.Builder trace(RestClient.Builder builder) {
    InvocationHandler handler =
        (standIn, called, arguments) -> {
          Object result = Proxies.call(builder, called, arguments);
          if (result == builder) {
            return standIn;
          }
          if (called.getName().equals("build")) {
            return Safely.get(() -> trace((RestClient) result), result);
          }
          return result instanceof RestClient.Builder copy ? trace(copy) : result;
        };
    return (RestClient.Builder) Proxies.standIn(builder, handler);
  }

  /** Spring Boot 4 moved the builder and its customizers to another package. */
  private Object trace(Object builder) {
    for (Method method : builder.getClass().getMethods()) {
      if (method.getName().equals("additionalCustomizers") && method.isVarArgs()) {
        Class<?> type = method.getParameterTypes()[0].getComponentType();
        Object customizers = Array.newInstance(type, 1);
        Array.set(customizers, 0, customizer(type));
        return ReflectionUtils.invokeMethod(method, builder, customizers);
      }
    }
    return builder;
  }

  private Object customizer(Class<?> type) {
    return Proxy.newProxyInstance(
        type.getClassLoader(),
        new Class<?>[] {type},
        (standIn, called, arguments) -> {
          if (arguments != null && arguments[0] instanceof RestTemplate template) {
            Safely.run(() -> trace(template));
            return null;
          }
          return called.getName().equals("equals")
              ? standIn == arguments[0]
              : Proxies.call(this, called, arguments);
        });
  }
}
