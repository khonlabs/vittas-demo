package io.github.khonlabs.vittas.internal.send;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Settings that somebody copied with a mistake. */
class SettingsTest {

  private static Settings of(String name, String value) {
    return new Settings(Map.of(name, value)::get, List.of());
  }

  @Test
  void aKeyFromAFileCanEndWithAnEmptyLine() {
    Settings settings = of("vittas.api-key", " vtk_1\n");
    settings.checkApiKey();
    assertThat(settings.apiKey()).isEqualTo("vtk_1");
  }

  @Test
  void aKeyThatCannotBeSentIsNeverPrinted() {
    assertThatThrownBy(of("vittas.api-key", "vtk_1\nvtk_2")::checkApiKey)
        .hasMessageContaining("Copy it again")
        .hasMessageNotContaining("vtk_");
  }

  @Test
  void saysThatJavaCannotReachAHostWithAnUnderscore() {
    assertThatThrownBy(() -> of("vittas.endpoint", "http://my_vittas:4318").endpointOf(Signal.LOGS))
        .hasMessageContaining("underscore");
  }
}
