package io.github.khonlabs.vittas.internal.service;

import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.spring.Proxies;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Stream;
import org.springframework.aop.framework.Advised;
import org.springframework.beans.factory.config.SmartInstantiationAwareBeanPostProcessor;

/**
 * Fills the fields of each bean that is measured with what Spring put into them, because other
 * classes of the app can read a field like {@code @Autowired OrderRepository orders} directly.
 */
final class ServiceFields implements SmartInstantiationAwareBeanPostProcessor {

  /** Two beans that need each other get one of the two before its fields have a value. */
  private final Map<String, Object> early = new ConcurrentHashMap<>();

  private static boolean isMeasured(Object bean) {
    return bean instanceof Advised proxy
        && Stream.of(proxy.getAdvisors()).anyMatch(ServiceSteps.class::isInstance);
  }

  @Override
  public Object getEarlyBeanReference(Object bean, String name) {
    if (isMeasured(bean)) {
      early.put(name, bean);
    }
    return bean;
  }

  @Override
  public Object postProcessAfterInitialization(Object bean, String name) {
    Object handedOut = early.remove(name);
    Object proxy = handedOut == null ? bean : handedOut;
    if (isMeasured(proxy)) {
      Safely.run(() -> Proxies.fill(proxy));
    }
    return bean;
  }
}
