package io.github.khonlabs.vittas.internal.spring;

import java.lang.annotation.Annotation;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.lang.reflect.Proxy;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.stream.Stream;
import org.aopalliance.intercept.MethodInterceptor;
import org.springframework.aop.framework.Advised;
import org.springframework.aop.framework.AopProxyUtils;
import org.springframework.aop.framework.ProxyFactory;
import org.springframework.asm.Type;
import org.springframework.util.ClassUtils;
import org.springframework.util.ReflectionUtils;

/**
 * Puts an object in the place of a bean, the way Spring does it for {@code @Transactional}. It is
 * of a class that Java makes at runtime, a subclass of the one that the app wrote.
 */
public final class Proxies {

  private static final ClassValue<Class<?>[]> INTERFACES =
      new ClassValue<>() {
        @Override
        protected Class<?>[] computeValue(Class<?> type) {
          List<Class<?>> all =
              Stream.of(ClassUtils.getAllInterfacesForClass(type))
                  .<Class<?>>map(part -> part)
                  .filter(part -> Modifier.isPublic(part.getModifiers()))
                  .toList();
          // Java finds the class for a single interface much faster, and most drivers name those
          // that another one already includes
          return all.stream()
              .filter(part ->
                  all.stream().noneMatch(other -> other != part && part.isAssignableFrom(other)))
              .toArray(Class<?>[]::new);
        }
      };

  /**
   * Annotations that do not make anyone call a method on what is in the place of a bean. Spring
   * looks at some of them before anyone can replace it, and others are only for the reader.
   */
  private static final List<String> HARMLESS =
      List.of(
          "jakarta.annotation.",
          "javax.annotation.",
          "org.springframework.beans.",
          "org.springframework.lang.");

  /** It writes into others of its kind, but only into new ones that it copies itself to. */
  private static final String HIKARI = "com.zaxxer.hikari.";

  private Proxies() {}

  /** Calls the interceptor for every method of a bean, or gives back the bean when it cannot. */
  public static Object around(Object bean, MethodInterceptor interceptor) {
    if (bean instanceof Advised proxy && !proxy.isFrozen()) {
      proxy.addAdvice(0, interceptor);
      return bean;
    }
    return around(bean, interceptor, isReplaceable(bean.getClass()));
  }

  /**
   * @param isReplaceable whether nobody can tell a subclass from the class of the bean
   */
  public static Object around(Object bean, MethodInterceptor interceptor, boolean isReplaceable) {
    Class<?> type = bean.getClass();
    // Nobody can ask for a class that they do not see, so its interfaces are enough
    if (!isReplaceable && Modifier.isPublic(type.getModifiers())) {
      return bean;
    }
    ProxyFactory factory = new ProxyFactory(bean);
    factory.setProxyTargetClass(isReplaceable);
    factory.addAdvice(interceptor);
    Object proxy = factory.getProxy(type.getClassLoader());
    fill(proxy);
    return proxy;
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
   * Says whether nobody can tell a subclass from the class itself. A call that the subclass does
   * not see runs on an object whose own fields are empty.
   */
  public static boolean isReplaceable(Class<?> type) {
    if (type.isInterface() || type.isSealed() || Modifier.isFinal(type.getModifiers())) {
      return false;
    }
    if (Stream.of(type.getDeclaredConstructors()).allMatch(Proxies::isPrivate)) {
      return false;
    }
    Set<String> hidden = new HashSet<>();
    boolean areShared = false;
    for (Class<?> part : partsOf(type)) {
      // Java keeps others from adding classes to its own packages, and from reading them
      if (part.getName().startsWith("java.")) {
        return false;
      }
      if (part.getName().startsWith(HIKARI)) {
        continue;
      }
      for (Method method : part.getDeclaredMethods()) {
        if (escapes(method, type)) {
          return false;
        }
        if (isHidden(method)) {
          hidden.add(method.getName() + ":" + Type.getMethodDescriptor(method));
          areShared |= !Modifier.isPrivate(method.getModifiers());
        }
      }
      for (Field field : part.getDeclaredFields()) {
        if (Modifier.isStatic(field.getModifiers()) || isFilled(field)) {
          continue;
        }
        // Any class can read it, and there is no end to where to look
        if (Modifier.isPublic(field.getModifiers())) {
          return false;
        }
        hidden.add(field.getName() + ":" + Type.getDescriptor(field.getType()));
        areShared |= !Modifier.isPrivate(field.getModifiers());
      }
    }
    return !Insiders.reachInto(type, hidden, areShared);
  }

  /** The class and all above it, without {@link Object}. */
  static List<Class<?>> partsOf(Class<?> type) {
    return Stream.<Class<?>>iterate(
            type, part -> part != null && part != Object.class, Class::getSuperclass)
        .toList();
  }

  private static boolean isPrivate(Constructor<?> constructor) {
    return Modifier.isPrivate(constructor.getModifiers());
  }

  /** Whether a call from anywhere can miss the subclass, or would not work the same through it. */
  private static boolean escapes(Method method, Class<?> type) {
    int modifiers = method.getModifiers();
    if (Modifier.isStatic(modifiers) || method.isSynthetic()) {
      return false;
    }
    if (Modifier.isPrivate(modifiers)) {
      return Stream.of(method.getAnnotations()).anyMatch(Proxies::letsSpringCall);
    }
    boolean isOutOfReach =
        !Modifier.isPublic(modifiers)
            && !Modifier.isProtected(modifiers)
            && !method.getDeclaringClass().getPackage().equals(type.getPackage());
    return isOutOfReach
        || Modifier.isFinal(modifiers) && Modifier.isPublic(modifiers)
        || isSuspending(method);
  }

  /**
   * A function of Kotlin that can wait. Spring runs one behind a proxy with Reactor, which starts
   * it later and does not wait for its end when the caller gives up.
   */
  private static boolean isSuspending(Method method) {
    Class<?>[] parameters = method.getParameterTypes();
    return parameters.length > 0
        && parameters[parameters.length - 1].getName().equals("kotlin.coroutines.Continuation");
  }

  /** Whether a call goes to the empty subclass, for the few that can make it. */
  private static boolean isHidden(Method method) {
    int modifiers = method.getModifiers();
    return !Modifier.isStatic(modifiers)
        && (Modifier.isPrivate(modifiers) || Modifier.isFinal(modifiers));
  }

  /** Such as {@code @Scheduled}. Spring finds the method and calls it on what is in the place. */
  private static boolean letsSpringCall(Annotation annotation) {
    String name = annotation.annotationType().getName();
    return HARMLESS.stream().noneMatch(name::startsWith);
  }

  /** One with an annotation is there for Spring to fill, and never changes after that. */
  private static boolean isFilled(Field field) {
    return field.getAnnotations().length > 0
        && !Modifier.isFinal(field.getModifiers())
        && !Modifier.isStatic(field.getModifiers());
  }

  /**
   * Gives a replaced bean what Spring put into the fields of the real one. Others can read them,
   * and reading a field does not go through any method.
   */
  public static void fill(Object proxy) {
    Object real = AopProxyUtils.getSingletonTarget(proxy);
    if (real == null || !real.getClass().isInstance(proxy)) {
      return;
    }
    ReflectionUtils.doWithFields(
        real.getClass(),
        field -> {
          if (field.trySetAccessible()) {
            field.set(proxy, field.get(real));
          }
        },
        Proxies::isFilled);
  }
}
