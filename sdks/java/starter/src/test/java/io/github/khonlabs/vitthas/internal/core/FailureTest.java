package io.github.khonlabs.vitthas.internal.core;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.ConnectException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.nio.channels.ClosedChannelException;
import java.sql.SQLException;
import org.junit.jupiter.api.Test;

class FailureTest {

  private static final Throwable REFUSED = new ConnectException("Connection refused");

  private static String messageOf(Throwable thrown) {
    return Failure.messageOf(thrown, null);
  }

  @Test
  void tellsAboutTheRootCause() {
    Throwable thrown =
        new IllegalStateException("Cannot place it", new IllegalArgumentException("No amount"));
    assertThat(Failure.typeOf(thrown)).isEqualTo("java.lang.IllegalArgumentException");
    assertThat(messageOf(thrown)).isEqualTo("No amount");
  }

  @Test
  void hidesSecretsAndQueriesInTheMessage() {
    assertThat(messageOf(new IllegalStateException("No answer of https://pay.com/a?key=1")))
        .isEqualTo("No answer of https://pay.com/a");
  }

  @Test
  void saysWhichServerRefusedTheConnection() {
    assertThat(messageOf(new SQLException("Connection to db:5432 refused. Is it up?", REFUSED)))
        .isEqualTo("Connection refused: db:5432");
    assertThat(
            messageOf(new RuntimeException("Unable to connect to db/<unresolved>:6379", REFUSED)))
        .isEqualTo("Connection refused: db:6379");
    assertThat(messageOf(new RuntimeException("GET \"http://stock/items\": refused", REFUSED)))
        .isEqualTo("Connection refused: stock");
    assertThat(messageOf(new SocketTimeoutException("Connect timed out")))
        .isEqualTo("Connect timed out");
    assertThat(messageOf(new UnknownHostException("db"))).isEqualTo("Unknown host: db");
  }

  @Test
  void theStepKnowsBestWhichServerItCalled() {
    assertThat(Failure.messageOf(REFUSED, "stock:80")).isEqualTo("Connection refused: stock:80");
    assertThat(
            Failure.messageOf(new ConnectException("Connection refused: db/10.0.0.2:80"), "db:80"))
        .isEqualTo("Connection refused: db:80");
  }

  @Test
  void whatJavaMetBelowAFailedConnectionDoesNotMatter() {
    Throwable thrown = new ConnectException();
    thrown.initCause(new ClosedChannelException());
    assertThat(Failure.typeOf(thrown)).isEqualTo("java.net.ConnectException");
    assertThat(Failure.messageOf(thrown, "stock:80")).isEqualTo("Could not connect: stock:80");
  }
}
