package io.github.khonlabs.vittas.internal.web;

import static java.util.stream.Collectors.joining;

import io.github.khonlabs.vittas.internal.core.Causes;
import io.github.khonlabs.vittas.internal.spring.Classes;
import jakarta.validation.ConstraintViolationException;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.springframework.beans.TypeMismatchException;
import org.springframework.util.ClassUtils;
import org.springframework.util.ReflectionUtils;
import org.springframework.validation.Errors;
import org.springframework.validation.FieldError;
import org.springframework.validation.method.MethodValidationResult;
import org.springframework.validation.method.ParameterErrors;
import org.springframework.validation.method.ParameterValidationResult;
import org.springframework.web.bind.MissingRequestValueException;
import org.springframework.web.multipart.support.MissingServletRequestPartException;

/**
 * The declared fields that were not accepted and the rules they broke, such as {@code amount:
 * Positive}. Never the value, and not the message either, because it can contain the value.
 */
final class InvalidFields {

  /** The library that throws it is optional, so its class cannot be named here. */
  private static final String CONSTRAINT_VIOLATION =
      "jakarta.validation.ConstraintViolationException";

  /** Enough to see what is wrong, even when every item of a long list is. */
  private static final int MAX = 20;

  /** Positions in a list and keys of a map are not names of fields. */
  private static final Pattern KEY = Pattern.compile("\\[[^\\]]*]");

  private InvalidFields() {}

  /**
   * Gives nothing when the exception is not about the input.
   *
   * @param parameter the argument of the controller that was read, or empty when it is not known
   */
  static String in(Throwable thrown, String parameter) {
    String fields =
        Causes.of(thrown).stream()
            .flatMap(cause -> problemsIn(cause, parameter))
            .distinct()
            .limit(MAX)
            .collect(joining("\n"));
    return fields.isEmpty() ? null : fields;
  }

  /**
   * What takes the place of a message that repeats what the caller sent, such as {@code Invalid
   * input at amount: Positive}. Gives nothing for an exception that has a message of its own.
   */
  static String messageOf(Throwable thrown) {
    boolean isList =
        Causes.any(
            thrown,
            cause ->
                cause instanceof Errors
                    || cause instanceof MethodValidationResult
                    || cause.getClass().getName().equals(CONSTRAINT_VIOLATION));
    String fields = isList ? in(thrown, "") : null;
    return fields == null ? null : "Invalid input at " + fields.replace("\n", ", ");
  }

  /** Whether an exception says that the arguments of a controller broke a rule. */
  static boolean isAbout(Class<?> controller, Throwable thrown) {
    return thrown != null
        && thrown.getClass().getName().equals(CONSTRAINT_VIOLATION)
        && Violations.areIn(thrown, controller);
  }

  private static Stream<String> problemsIn(Throwable cause, String parameter) {
    if (cause instanceof Errors errors) {
      return problemsIn(errors, "");
    }
    if (cause instanceof MethodValidationResult result) {
      return result.getParameterValidationResults().stream().flatMap(InvalidFields::problemsIn);
    }
    if (cause instanceof TypeMismatchException mismatch) {
      return Stream.of(describe(parameter, expected(mismatch.getRequiredType())));
    }
    if (cause instanceof MissingRequestValueException
        || cause instanceof MissingServletRequestPartException) {
      return Stream.of(describe(parameter, "required"));
    }
    return switch (nameOf(cause)) {
      case CONSTRAINT_VIOLATION -> Violations.in(cause);
      case "com.fasterxml.jackson.databind", "tools.jackson.databind" -> Stream.of(jsonIn(cause));
      default -> Stream.empty();
    };
  }

  /**
   * Jackson has two versions with different packages, and an exception for each kind of problem.
   */
  private static String nameOf(Throwable cause) {
    Method path = ClassUtils.getMethodIfAvailable(cause.getClass(), "getPath");
    boolean isJson = path != null && cause.getClass().getName().contains(".jackson.databind.");
    return isJson
        ? cause.getClass().getName().replaceAll("\\.databind\\..*", ".databind")
        : cause.getClass().getName();
  }

  private static Stream<String> problemsIn(Errors errors, String prefix) {
    return errors.getAllErrors().stream()
        .map(error -> {
          String field = error instanceof FieldError wrong ? prefix + wrong.getField() : prefix;
          boolean isMismatch = TypeMismatchException.ERROR_CODE.equals(error.getCode());
          return describe(
              field,
              isMismatch
                  ? expected(errors.getFieldType(((FieldError) error).getField()))
                  : error.getCode());
        });
  }

  private static Stream<String> problemsIn(ParameterValidationResult result) {
    if (result instanceof ParameterErrors errors) {
      return problemsIn((Errors) errors, "");
    }
    String name = result.getMethodParameter().getParameterName();
    return result.getResolvableErrors().stream()
        .map(error -> {
          String[] codes = error.getCodes();
          // From the most exact to the most common one, which is the name of the rule
          return describe(name, codes == null ? "" : codes[codes.length - 1]);
        });
  }

  /** Only loaded in an app that has the library, which is where the exception comes from. */
  private static final class Violations {

    static boolean areIn(Throwable thrown, Class<?> type) {
      return ((ConstraintViolationException) thrown)
          .getConstraintViolations().stream()
              .anyMatch(violation ->
                  violation.getRootBeanClass() != null
                      && Classes.writtenBy(violation.getRootBeanClass())
                          == Classes.writtenBy(type));
    }

    static Stream<String> in(Throwable cause) {
      return ((ConstraintViolationException) cause)
          .getConstraintViolations().stream()
              .map(violation -> {
                // Such as `place.amount`, where the first part is the method
                String path = violation.getPropertyPath().toString();
                String rule =
                    violation
                        .getConstraintDescriptor()
                        .getAnnotation()
                        .annotationType()
                        .getSimpleName();
                return describe(path.substring(path.indexOf('.') + 1), rule);
              });
    }
  }

  private static String jsonIn(Throwable cause) {
    List<String> fields = new ArrayList<>();
    if (call(cause, "getPath") instanceof List<?> path) {
      for (Object part : path) {
        Object name = call(part, "getPropertyName", "getFieldName");
        // The caller chooses the keys of a map, so they are values
        boolean isDeclared = name != null && !isMap(call(part, "getFrom", "from"));
        fields.add(isDeclared ? name.toString() : "*");
      }
    }
    if (cause.getClass().getSimpleName().equals("UnrecognizedPropertyException")) {
      // The caller chose this name, so it is a value
      fields.remove(fields.size() - 1);
      return describe(String.join(".", fields), "has a field that is not declared");
    }
    return describe(String.join(".", fields), expected((Class<?>) call(cause, "getTargetType")));
  }

  /**
   * @param from what has the field, or only its class
   */
  private static boolean isMap(Object from) {
    return from instanceof Map || from instanceof Class<?> type && Map.class.isAssignableFrom(type);
  }

  /** Calls the first of the methods that there is. */
  private static Object call(Object target, String... names) {
    return Stream.of(names)
        .map(name -> ClassUtils.getMethodIfAvailable(target.getClass(), name))
        .filter(method -> method != null)
        .findFirst()
        .map(method -> ReflectionUtils.invokeMethod(method, target))
        .orElse(null);
  }

  private static String describe(String field, String rule) {
    String name = field == null ? "" : KEY.matcher(field).replaceAll(".*");
    return name.isEmpty() ? rule : name + ": " + rule;
  }

  private static String expected(Class<?> type) {
    if (type == null) {
      return "Expected another type";
    }
    Class<?> known = ClassUtils.resolvePrimitiveIfNecessary(type);
    String name = known.getSimpleName();
    if (Number.class.isAssignableFrom(known)) {
      name = "number";
    } else if (known == Boolean.class) {
      name = "boolean";
    } else if (known == String.class) {
      name = "string";
    } else if (known.isArray() || Collection.class.isAssignableFrom(known)) {
      name = "array";
    }
    return "Expected " + name;
  }
}
