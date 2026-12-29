package io.github.khonlabs.vittas.internal.spring;

import io.github.khonlabs.vittas.internal.core.Safely;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;
import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.beans.factory.config.BeanPostProcessor;

/**
 * Changes something inside of beans once every bean is ready. The app can still change them itself
 * while it starts, and then has to find what it put there. A bean that is made later is changed
 * right away.
 */
public final class AfterStartup implements BeanPostProcessor, SmartInitializingSingleton {

  private record Change<T>(Class<T> type, Consumer<T> work) {

    void apply(Object bean) {
      if (type.isInstance(bean)) {
        Safely.run(() -> work.accept(type.cast(bean)));
      }
    }
  }

  private final List<Change<?>> changes = new ArrayList<>();

  /** Nothing once the app has started. */
  private List<Object> waiting = new ArrayList<>();

  public <T> AfterStartup change(Class<T> type, Consumer<T> work) {
    changes.add(new Change<>(type, work));
    return this;
  }

  @Override
  public Object postProcessAfterInitialization(Object bean, String name) {
    add(bean);
    return bean;
  }

  /** Takes an object that is no bean, but is made for the app in the same way. */
  public void add(Object bean) {
    if (changes.stream().noneMatch(change -> change.type().isInstance(bean))) {
      return;
    }
    synchronized (this) {
      if (waiting != null) {
        waiting.add(bean);
        return;
      }
    }
    apply(bean);
  }

  @Override
  public void afterSingletonsInstantiated() {
    List<Object> ready;
    synchronized (this) {
      ready = waiting == null ? List.of() : waiting;
      waiting = null;
    }
    ready.forEach(this::apply);
  }

  private void apply(Object bean) {
    changes.forEach(change -> change.apply(bean));
  }
}
