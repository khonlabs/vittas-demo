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
        PublicField.class,
        VisibleField.class,
        Compared.class,
        Signalled.class,
        FinalMethod.class,
        FinalService.class,
        HiddenConstructor.class,
        Outer.Nested.class,
        ThreadPoolExecutor.class,
      })
  void aClassThatOthersCanReachIntoIsLeftAlone(Class<?> type) {
    assertThat(Proxies.isReplaceable(type)).isFalse();
  }

  @ParameterizedTest
  @ValueSource(classes = {UnusedField.class, Outer.Alone.class, Outer.WithParts.class})
  void aClassWithPartsThatNobodyElseUsesIsReplaced(Class<?> type) {
    assertThat(Proxies.isReplaceable(type)).isTrue();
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

class PublicField {
  public int count = 3;
}

class VisibleField {
  int count = 3;
}

class Neighbor {
  int read(VisibleField other) {
    return other.count;
  }
}

class UnusedField {
  int count = 3;
}

class Compared {
  private int count = 3;

  boolean isMoreThan(Compared other) {
    return count > other.count;
  }
}

class Signalled {
  synchronized void wake() {
    notifyAll();
  }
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

  String open(Nested nested) {
    return nested.secret;
  }

  static class Alone {
    private final String secret = "letter".strip();

    String open() {
      return secret;
    }
  }

  /** The object inside knows the real one, and never what is in its place. */
  static class WithParts {
    private int count;

    class Part {
      int raise() {
        return ++count;
      }
    }

    Part part() {
      return new Part();
    }
  }
}
