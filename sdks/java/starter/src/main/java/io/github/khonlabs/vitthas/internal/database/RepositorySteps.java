package io.github.khonlabs.vitthas.internal.database;

import io.github.khonlabs.vitthas.internal.core.Layer;
import io.github.khonlabs.vitthas.internal.core.Step;
import io.github.khonlabs.vitthas.internal.core.StepOptions;
import io.github.khonlabs.vitthas.internal.spring.Classes;
import java.lang.reflect.Method;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.aopalliance.intercept.MethodInterceptor;
import org.aopalliance.intercept.MethodInvocation;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.data.repository.core.support.RepositoryFactoryBeanSupport;

/**
 * Measures the repositories that Spring Data makes, for any database. The app only writes an
 * interface, so its methods are what the developer knows.
 */
final class RepositorySteps implements BeanPostProcessor {

  @Override
  public Object postProcessBeforeInitialization(Object bean, String name) {
    if (bean instanceof RepositoryFactoryBeanSupport<?, ?, ?> maker) {
      maker.addRepositoryFactoryCustomizer(factory ->
          factory.addRepositoryProxyPostProcessor((proxy, repository) ->
              // First, so that the transaction of a method belongs to it
              proxy.addAdvice(0, new Traced(repository.getRepositoryInterface()))));
    }
    return bean;
  }

  private record Traced(Class<?> type, Map<Method, StepOptions> known)
      implements MethodInterceptor {

    Traced(Class<?> type) {
      this(type, new ConcurrentHashMap<>());
    }

    @Override
    public Object invoke(MethodInvocation call) throws Throwable {
      return Step.measure(known.computeIfAbsent(call.getMethod(), this::describe), call::proceed);
    }

    private StepOptions describe(Method method) {
      String name = Classes.nameOf(type, method);
      StepOptions options = StepOptions.of(name, Layer.PROVIDER, "Spring Data repository").lazy();
      return Classes.inPackage(options, type);
    }
  }
}
