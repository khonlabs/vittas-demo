package io.github.khonlabs.vittas.internal.core;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.File;
import java.io.IOException;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

class OpenEndedTest {

  private static JsonNode examples() throws IOException {
    return new ObjectMapper().readTree(new File("../../open-ended.json"));
  }

  private static String text(JsonNode value) {
    return value.isNull() ? null : value.asText();
  }

  private static Double number(JsonNode value) {
    return value.isNull() ? null : value.asDouble();
  }

  @Test
  void anAnswerIsOpenEndedByItsContentType() throws IOException {
    assertThat(examples().get("openEndedTypes").valueStream().map(OpenEndedTest::text))
        .isNotEmpty()
        .allMatch(type -> OpenEnded.has(200, type));
    assertThat(examples().get("otherTypes").valueStream().map(OpenEndedTest::text))
        .isNotEmpty()
        .noneMatch(type -> OpenEnded.has(200, type));
  }

  static Stream<Arguments> answers() throws IOException {
    return examples()
        .get("answers")
        .valueStream()
        .map(answer -> Arguments.of(answer.get("name").asText(), answer));
  }

  @ParameterizedTest(name = "{0}")
  @MethodSource("answers")
  void anOpenEndedAnswerBeganLikeInEveryOtherLanguage(String name, JsonNode answer) {
    OpenEnded.Sent sent =
        new OpenEnded.Sent(number(answer.get("headersMs")), number(answer.get("firstPartMs")));
    assertThat(
            OpenEnded.answeredMs(
                answer.get("method").asText(),
                answer.get("statusCode").asInt(0),
                text(answer.get("contentType")),
                sent,
                answer.get("endMs").asDouble()))
        .isEqualTo(number(answer.get("answeredMs")));
  }
}
