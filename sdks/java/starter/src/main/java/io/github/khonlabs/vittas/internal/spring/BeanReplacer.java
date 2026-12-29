package io.github.khonlabs.vittas.internal.spring;

import io.github.khonlabs.vittas.internal.core.Safely;
import java.lang.reflect.Method;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.beans.factory.config.ConfigurableListableBeanFactory;
import org.springframework.beans.factory.config.SmartInstantiationAwareBeanPostProcessor;
import org.springframework.beans.factory.support.RootBeanDefinition;

/**
 * Puts something that measures in the place of each bean of a type.
 *
 * @param <T> the type
 */
public abstract class BeanReplacer<T> implements SmartInstantiationAwareBeanPostProcessor {

  private final Class<T> type;
  private final ConfigurableListableBeanFactory beans;

  /** Two beans that need each other get one of the two before it is ready. */
  private final Map<String, Object> early = new ConcurrentHashMap<>();

  protected BeanReplacer(Class<T> type, ConfigurableListableBeanFactory beans) {
    this.type = type;
    this.beans = beans;
  }

  /** Gives what takes the place of a bean, or the bean itself when it has to stay. */
  protected abstract Object replace(T bean, String name);

  @Override
  public Object getEarlyBeanReference(Object bean, String name) {
    if (type.isInstance(bean)) {
      early.put(name, bean);
    }
    return replacementOf(bean, name);
  }

  @Override
  public Object postProcessAfterInitialization(Object bean, String name) {
    // Everybody has the same one, which was handed out before
    return early.remove(name) == null ? replacementOf(bean, name) : bean;
  }

  private Object replacementOf(Object bean, String name) {
    if (!type.isInstance(bean)) {
      return bean;
    }
    return Safely.get(
        () -> {
          Object replacement = replace(type.cast(bean), name);
          boolean isLikeIt = bean.getClass().isInstance(replacement);
          return isLikeIt || isWhatTheAppDeclares(name, replacement) ? replacement : bean;
        },
        bean);
  }

  /** The app can ask for the type that it wrote down for the bean, and only for that one. */
  private boolean isWhatTheAppDeclares(String name, Object replacement) {
    if (!beans.containsBeanDefinition(name)) {
      return false;
    }
    if (beans.isFactoryBean(name)) {
      Class<?> made = beans.getType(name, false);
      return made != null && made.isInstance(replacement);
    }
    if (!(beans.getMergedBeanDefinition(name) instanceof RootBeanDefinition definition)) {
      return false;
    }
    Method maker = definition.getResolvedFactoryMethod();
    Class<?> declared = maker == null ? definition.getBeanClass() : maker.getReturnType();
    return declared.isInstance(replacement);
  }
}
