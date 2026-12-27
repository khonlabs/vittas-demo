package io.github.khonlabs.vitthas.internal.web;

import io.github.khonlabs.vitthas.internal.core.Layer;
import io.github.khonlabs.vitthas.internal.core.Safely;
import io.github.khonlabs.vitthas.internal.core.StepOptions;
import io.github.khonlabs.vitthas.internal.spring.Classes;
import java.util.Locale;
import java.util.function.UnaryOperator;
import java.util.regex.Pattern;

/**
 * Describes the functions that a request passes through.
 *
 * <p>Java uses the same kind of class for everything, and does not say which one checks
 * permissions, so the name decides. A wrong guess can be corrected with a property such as {@code
 * vitthas.layers.TenantFilter=guard}, which {@code property} gives.
 */
record WebNames(UnaryOperator<String> property) {

  private static final Pattern GUARD =
      Pattern.compile(
          "(?i:auth|guard|permission|jwt|csrf|acl|rbac)"
              + "|^(?:Require|Ensure|Verify|Check|Only|Protect|Restrict)(?=[A-Z])");
  private static final Pattern PIPE =
      Pattern.compile("valid|schema|parse|multipart|sanitiz", Pattern.CASE_INSENSITIVE);

  /**
   * @param fallback for a lambda, which has no name of its own
   * @param usual the layer when the name does not say anything else
   */
  StepOptions describe(Class<?> type, String fallback, Layer usual, String nativeName) {
    String name = Classes.isLambda(type) ? fallback : Classes.nameOf(type);
    StepOptions options = StepOptions.of(name, layerOf(name, usual), nativeName);
    // Every app has these, and most of them do nothing for most requests
    return Classes.isFramework(type) ? options.lazy() : Classes.inPackage(options, type);
  }

  private Layer layerOf(String name, Layer usual) {
    String declared = property.apply("vitthas.layers." + name);
    if (declared != null) {
      try {
        return Layer.valueOf(declared.trim().toUpperCase(Locale.ROOT));
      } catch (IllegalArgumentException unknown) {
        Safely.warn(
            "\"" + declared + "\" is not a layer. The layer of " + name + " is guessed instead");
      }
    }
    if (GUARD.matcher(name).find()) {
      return Layer.GUARD;
    }
    return PIPE.matcher(name).find() ? Layer.PIPE : usual;
  }
}
