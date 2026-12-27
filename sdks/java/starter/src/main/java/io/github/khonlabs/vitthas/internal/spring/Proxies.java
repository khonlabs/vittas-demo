package io.github.khonlabs.vitthas.internal.spring;

import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.lang.reflect.Proxy;
import java.util.stream.Stream;
import org.aopalliance.intercept.MethodInterceptor;
import org.springframework.aop.framework.Advised;
import org.springframework.aop.framework.ProxyFactory;
import org.springframework.util.ClassUtils;

/**
 * Puts an object in the place of a bean, the way Spring does it for {@code @Transactional}. It is
 * of a class that Java makes at runtime, a subclass of the one that the app wrote.
 */
public final class Proxies {

  private static final ClassValue<Class<?>[]> INTERFACES =
      new ClassValue<>() {
        @Override
        protected Class<?>[] computeValue(Class<?> type) {
          return Stream.of(ClassUtils.getAllInterfacesForClass(type))
              .filter(part -> Modifier.isPublic(part.getModifiers()))
              .toArray(Class<?>[]::new);
        }
      };

  private Proxies() {}

  /** Calls the interceptor for every method of a bean, or gives back the bean when it cannot. */
  public static Object around(Object bean, MethodInterceptor interceptor) {
    if (bean instanceof Advised proxy && !proxy.isFrozen()) {
      proxy.addAdvice(0, interceptor);
      return bean;
    }
    Class<?> type = bean.getClass();
    boolean isReplaceable = isReplaceable(type);
    // Nobody can ask for a class that they do not see, so its interfaces are enough
    if (!isReplaceable && Modifier.isPublic(type.getModifiers())) {
      return bean;
    }
    ProxyFactory factory = new ProxyFactory(bean);
    factory.setProxyTargetClass(isReplaceable);
    factory.addAdvice(interceptor);
    return factory.getProxy(type.getClassLoader());
  }

  /**
   * Makes an object with every public interface of the real one, for objects that are no beans. The
   * app can go on using the interfaces of its driver.
   */
  public static Object standIn(Object target, InvocationHandler handler) {
    Class<?> type = target.getClass();
    return Proxy.newProxyInstance(type.getClassLoader(), INTERFACES.get(type), handler);
  }

  /** Calls the real object, and throws what it throws. */
  public static Object call(Object target, Method method, Object[] arguments) throws Throwable {
    try {
      return method.invoke(target, arguments);
    } catch (InvocationTargetException thrown) {
      throw thrown.getCause();
    }
  }

  /**
   * Says whether nobody can tell a subclass from the class itself. A subclass does not see calls to
   * final methods, and its own fields stay empty.
   */
  public static boolean isReplaceable(Class<?> type) {
    if (type.isInterface() || type.isSealed() || Modifier.isFinal(type.getModifiers())) {
      return false;
    }
    if (Stream.of(type.getDeclaredConstructors()).allMatch(Proxies::isPrivate)) {
      return false;
    }
    for (Class<?> part = type; part != Object.class; part = part.getSuperclass()) {
      boolean isOpen =
          Stream.of(part.getDeclaredMethods()).noneMatch(Proxies::isFinalForOthers)
              && Stream.of(part.getDeclaredFields()).noneMatch(Proxies::isForOthers);
      if (!isOpen) {
        return false;
      }
    }
    return true;
  }

  private static boolean isPrivate(Constructor<?> constructor) {
    return Modifier.isPrivate(constructor.getModifiers());
  }

  private static boolean isFinalForOthers(Method method) {
    int modifiers = method.getModifiers();
    return Modifier.isFinal(modifiers) && !Modifier.isStatic(modifiers) && isVisible(modifiers);
  }

  /** One with an annotation is there for Spring to fill, although others could read it. */
  private static boolean isForOthers(Field field) {
    int modifiers = field.getModifiers();
    return isVisible(modifiers)
        && !Modifier.isStatic(modifiers)
        && !field.isSynthetic()
        && field.getAnnotations().length == 0;
  }

  private static boolean isVisible(int modifiers) {
    return !Modifier.isPrivate(modifiers) && !Modifier.isProtected(modifiers);
  }
}
