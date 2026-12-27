package io.github.khonlabs.vitthas.internal.spring;

import io.github.khonlabs.vitthas.internal.core.Names;
import io.github.khonlabs.vitthas.internal.core.StepOptions;
import io.opentelemetry.api.common.Attributes;
import java.lang.reflect.Method;
import java.util.regex.Pattern;
import org.springframework.util.ClassUtils;

/** Names classes and methods the way people know them. */
public final class Classes {

  /** What every Spring Boot app has, and what measures an app. */
  private static final Pattern FRAMEWORK =
      Pattern.compile(
          "^(?:org\\.(?:springframework|apache|eclipse\\.jetty)|io\\.(?:opentelemetry|micrometer))\\.");

  private static final String LAMBDA = "$$Lambda";

  private Classes() {}

  public static boolean isFramework(Class<?> type) {
    return FRAMEWORK.matcher(type.getName()).find();
  }

  /** The class that the app wrote, when this one is a proxy that Spring made of it. */
  public static Class<?> writtenBy(Class<?> type) {
    return ClassUtils.getUserClass(type);
  }

  /** A lambda has a class that Java made up, as in {@code shop.Filters$$Lambda/0x01}. */
  public static boolean isLambda(Class<?> type) {
    return type.getName().contains(LAMBDA);
  }

  /** Such as {@code OrderService}. A class without a name is called like the one it is in. */
  public static String nameOf(Class<?> type) {
    if (isLambda(type)) {
      String outer = type.getName().substring(0, type.getName().indexOf(LAMBDA));
      return outer.substring(Math.max(outer.lastIndexOf('.'), outer.lastIndexOf('$')) + 1);
    }
    Class<?> own = writtenBy(type);
    return own.isAnonymousClass() ? nameOf(own.getEnclosingClass()) : own.getSimpleName();
  }

  /** Such as {@code OrderService.place}. */
  public static String nameOf(Class<?> type, Method method) {
    return nameOf(type) + "." + method.getName();
  }

  /** Adds the package of a class, which is what groups code in Java. */
  public static StepOptions inPackage(StepOptions options, Class<?> type) {
    String name = writtenBy(type).getPackageName();
    return name.isEmpty() ? options : options.with(Attributes.of(Names.MODULE, name));
  }
}
