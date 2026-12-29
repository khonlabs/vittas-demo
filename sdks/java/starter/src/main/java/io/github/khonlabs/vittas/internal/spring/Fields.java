package io.github.khonlabs.vittas.internal.spring;

import java.lang.reflect.Field;
import org.springframework.util.ReflectionUtils;

/**
 * Reads and changes what Spring and the servers keep to themselves. Only for places where nothing
 * public leads to the same thing.
 */
public final class Fields {

  private Fields() {}

  /** Gives nothing when there is no such field, so a new version costs a step and not the app. */
  public static <T> T read(Object target, String name, Class<T> type) {
    Field field = ReflectionUtils.findField(target.getClass(), name);
    if (field == null || !field.trySetAccessible()) {
      return null;
    }
    Object value = ReflectionUtils.getField(field, target);
    return type.isInstance(value) ? type.cast(value) : null;
  }

  /** Changes a field that has been read before, so it is there. */
  public static void write(Object target, String name, Object value) {
    Field field = ReflectionUtils.findField(target.getClass(), name);
    if (field != null && field.trySetAccessible()) {
      ReflectionUtils.setField(field, target, value);
    }
  }
}
