package io.github.khonlabs.vitthas.internal.service;

import io.github.khonlabs.vitthas.internal.spring.Classes;
import io.github.khonlabs.vitthas.internal.spring.Proxies;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.List;
import java.util.Objects;
import java.util.stream.Stream;
import org.springframework.beans.factory.BeanFactory;
import org.springframework.boot.autoconfigure.AutoConfigurationPackages;
import org.springframework.core.annotation.MergedAnnotations;
import org.springframework.core.annotation.MergedAnnotations.SearchStrategy;
import org.springframework.util.ClassUtils;

/** Tells the beans that the app wrote from all the others. */
final class AppBeans {

  /** Each of them has a step of its own, or only sets up the app. */
  private static final List<String> OTHER_ROLES =
      List.of(
          "org.springframework.stereotype.Controller",
          "org.springframework.web.bind.annotation.ControllerAdvice",
          "org.springframework.boot.context.properties.ConfigurationProperties",
          "org.aspectj.lang.annotation.Aspect");

  private static final List<Class<?>> OTHER_TYPES =
      Stream.of(
              "jakarta.servlet.Filter",
              "jakarta.servlet.Servlet",
              "org.springframework.beans.factory.FactoryBean",
              "org.springframework.beans.factory.config.BeanFactoryPostProcessor",
              "org.springframework.beans.factory.config.BeanPostProcessor",
              "org.springframework.web.method.support.HandlerMethodArgumentResolver",
              "org.springframework.web.method.support.HandlerMethodReturnValueHandler",
              "org.springframework.web.servlet.HandlerExceptionResolver",
              "org.springframework.web.servlet.HandlerInterceptor")
          .map(AppBeans::find)
          .filter(Objects::nonNull)
          .toList();

  private static final String CONFIGURATION =
      "org.springframework.context.annotation.Configuration";
  private static final String COMPONENT = "org.springframework.stereotype.Component";

  private final BeanFactory beans;

  AppBeans(BeanFactory beans) {
    this.beans = beans;
  }

  private static Class<?> find(String name) {
    ClassLoader loader = AppBeans.class.getClassLoader();
    return ClassUtils.isPresent(name, loader) ? ClassUtils.resolveClassName(name, loader) : null;
  }

  boolean isMeasured(Class<?> given) {
    if (Proxy.isProxyClass(given) || ClassUtils.isLambdaClass(given)) {
      return false;
    }
    Class<?> type = Classes.writtenBy(given);
    if (Classes.isFramework(type)
        || OTHER_TYPES.stream().anyMatch(other -> other.isAssignableFrom(type))) {
      return false;
    }
    MergedAnnotations annotations = annotationsOf(type);
    return (isInApp(type) || annotations.isPresent(COMPONENT))
        && OTHER_ROLES.stream().noneMatch(annotations::isPresent)
        && Proxies.isReplaceable(type);
  }

  boolean isMeasured(Method method, Class<?> given) {
    if (Classes.isFramework(method.getDeclaringClass())
        || method.getDeclaringClass() == Object.class) {
      return false;
    }
    // Methods that make beans are only for Spring, but a small app can have a schedule there too
    Class<?> type = Classes.writtenBy(given);
    return !annotationsOf(type).isPresent(CONFIGURATION) || Trigger.of(method, type) != null;
  }

  private static MergedAnnotations annotationsOf(Class<?> type) {
    return MergedAnnotations.from(type, SearchStrategy.TYPE_HIERARCHY);
  }

  /** Beans can also come from methods, without any annotation on their class. */
  private boolean isInApp(Class<?> type) {
    return AutoConfigurationPackages.has(beans)
        && AutoConfigurationPackages.get(beans).stream()
            .anyMatch(name -> (type.getPackageName() + ".").startsWith(name + "."));
  }
}
