package io.github.khonlabs.vitthas.internal.outgoing;

import io.github.khonlabs.vitthas.internal.core.Safely;
import io.github.khonlabs.vitthas.internal.spring.Proxies;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.function.Consumer;
import org.springframework.beans.factory.FactoryBean;
import org.springframework.core.Ordered;
import org.springframework.util.ReflectionUtils;

/**
 * Measures the clients that Spring 7 makes for {@code @ImportHttpServices}. It asks beans of a type
 * to set them up, and Spring 6 does not have that type, so this makes one at runtime.
 *
 * @param <T> the builder of a client
 */
final class HttpInterfaceSteps<T> implements FactoryBean<Object> {

  private final Class<?> configurer;
  private final Class<T> builder;
  private final Consumer<T> trace;

  HttpInterfaceSteps(Class<?> configurer, Class<T> builder, Consumer<T> trace) {
    this.configurer = configurer;
    this.builder = builder;
    this.trace = trace;
  }

  @Override
  public Class<?> getObjectType() {
    return configurer;
  }

  @Override
  public Object getObject() {
    return Proxy.newProxyInstance(
        configurer.getClassLoader(),
        new Class<?>[] {configurer},
        (standIn, called, arguments) ->
            switch (called.getName()) {
              case "configureGroups" -> {
                Safely.run(() -> configure(arguments[0]));
                yield null;
              }
              // After the app has chosen how requests are made
              case "getOrder" -> Ordered.LOWEST_PRECEDENCE;
              case "equals" -> standIn == arguments[0];
              default -> Proxies.call(this, called, arguments);
            });
  }

  private void configure(Object groups) {
    for (Method method : ReflectionUtils.getAllDeclaredMethods(groups.getClass())) {
      if (method.getName().equals("forEachGroup") && !method.isBridge()) {
        ReflectionUtils.makeAccessible(method);
        ReflectionUtils.invokeMethod(method, groups, callback(method.getParameterTypes()[0]));
        return;
      }
    }
  }

  /** Gets the name of a group, the builder of its client, and one for its interfaces. */
  private Object callback(Class<?> type) {
    return Proxy.newProxyInstance(
        type.getClassLoader(),
        new Class<?>[] {type},
        (standIn, called, arguments) -> {
          if (arguments != null && arguments.length > 1 && builder.isInstance(arguments[1])) {
            Safely.run(() -> trace.accept(builder.cast(arguments[1])));
          }
          return null;
        });
  }
}
