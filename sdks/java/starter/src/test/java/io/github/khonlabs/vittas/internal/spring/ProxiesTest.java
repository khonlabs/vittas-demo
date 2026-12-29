package io.github.khonlabs.vittas.internal.spring;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.concurrent.ThreadPoolExecutor;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.aop.support.AopUtils;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.event.EventListener;

/** Which classes can have another one in their place without anybody noticing. */
class ProxiesTest {

  private static Object replace(Object bean) {
    return Proxies.around(bean, call -> call.proceed());
  }

  @Test
  void aClassWithNothingToReachPastItsMethodsIsReplaced() {
    Object replaced = replace(new PlainService());
    assertThat(AopUtils.isCglibProxy(replaced)).isTrue();
    assertThat(((PlainService) replaced).greet()).isEqualTo("hello Ada");
  }

  @Test
  void aFieldThatSpringFilledCanStillBeRead() {
    InjectedService real = new InjectedService();
    real.address = "http://localhost";
    assertThat(((InjectedService) replace(real)).address).isEqualTo("http://localhost");
  }

  /** On an object in its place, each of these would see fields that are empty. */
  @ParameterizedTest
  @ValueSource(
      classes = {
        PrivateListener.class,
        VisibleField.class,
        FinalMethod.class,
        FinalService.class,
        HiddenConstructor.class,
        Outer.Nested.class,
        ThreadPoolExecutor.class,
      })
  void aClassThatOthersCanReachIntoIsLeftAlone(Class<?> type) {
    assertThat(Proxies.isReplaceable(type)).isFalse();
  }
}

class PlainService {
  private final String name = "Ada".strip();

  public String greet() {
    return "hello " + name;
  }
}

class InjectedService {
  @Value("${address}")
  String address;
}

class PrivateListener {
  @EventListener
  private void on(String event) {}
}

class VisibleField {
  int count = 3;
}

class FinalMethod {
  public final void run() {}
}

final class FinalService {}

class HiddenConstructor {
  private HiddenConstructor() {}
}

class Outer {
  static class Nested {
    private final String secret = "letter".strip();
  }
}
