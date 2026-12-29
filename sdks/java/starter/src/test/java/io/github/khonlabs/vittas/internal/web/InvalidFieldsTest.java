package io.github.khonlabs.vittas.internal.web;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.validation.BindException;
import org.springframework.validation.FieldError;

/** What takes the place of a message with the input of the caller in it. */
class InvalidFieldsTest {

  @Test
  void namesTheFieldsAndTheRulesTheyBroke() {
    BindException refused = new BindException(new Object(), "form");
    refused.addError(refusal("email", "Email"));
    refused.addError(refusal("notes[ada@example.com].text", "Size"));
    assertThat(InvalidFields.messageOf(new IllegalStateException(refused)))
        .isEqualTo("Invalid input at email: Email, notes.*.text: Size");
  }

  @Test
  void leavesOtherExceptionsAlone() {
    assertThat(InvalidFields.messageOf(new IllegalStateException("The printer is on fire")))
        .isNull();
  }

  private static FieldError refusal(String field, String rule) {
    return new FieldError(
        "form", field, "ada@example.com", false, new String[] {rule}, null, "ada@example.com");
  }
}
