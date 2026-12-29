package io.github.khonlabs.vittas.internal.clean;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.File;
import java.io.IOException;
import java.net.URI;
import java.time.Duration;
import java.util.List;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.MethodSource;

class CleanTest {

  /** The texts that the SDKs of all languages clean the same way, each with what is left of it. */
  private static Stream<Arguments> examplesOf(String kind) throws IOException {
    JsonNode examples = new ObjectMapper().readTree(new File("../../cleaning.json")).get(kind);
    return examples
        .valueStream()
        .map(example -> Arguments.of(example.get(0).asText(), example.get(1).asText()));
  }

  static Stream<Arguments> texts() throws IOException {
    return examplesOf("text");
  }

  static Stream<Arguments> databaseErrors() throws IOException {
    return examplesOf("databaseErrors");
  }

  static Stream<Arguments> paths() throws IOException {
    return examplesOf("paths");
  }

  @ParameterizedTest
  @MethodSource("texts")
  void secretsInTextAreHidden(String text, String hidden) {
    assertThat(Secrets.hide(text, 1_000)).isEqualTo(hidden);
  }

  @ParameterizedTest
  @MethodSource("databaseErrors")
  void valuesThatADatabaseRepeatsAreHidden(String message, String shape) {
    assertThat(Message.clean(message)).isEqualTo(shape);
  }

  @ParameterizedTest
  @MethodSource("paths")
  void pathsLoseTheirIds(String path, String shape) {
    assertThat(Address.of(URI.create("https://shop.com" + path)).target())
        .isEqualTo("shop.com" + shape);
  }

  @ParameterizedTest
  @CsvSource(
      delimiter = '|',
      quoteCharacter = '~',
      textBlock =
          """
          Duplicate entry 'ada@exam            | Duplicate entry '?'
          invalid input value for enum a: "ada | invalid input value for enum a: "?"
          password: "hunter                    | password: [Redacted]
          tokens: ['a', 'b                     | tokens: [Redacted]
          """)
  void aValueThatWasCutIsHiddenToTheEnd(String text, String hidden) {
    assertThat(Message.clean(text)).isEqualTo(hidden);
  }

  @ParameterizedTest
  @CsvSource(
      delimiter = '|',
      quoteCharacter = '~',
      textBlock =
          """
          postgresql | SELECT "e-mail", total FROM orders WHERE name = 'O''Brien' AND total > 12.50 AND id = 0xFF | SELECT "e-mail", total FROM orders WHERE name = ? AND total > ? AND id = ?
          postgresql | SELECT col1 FROM table2 WHERE a = $1 AND b = $2             | SELECT col1 FROM table2 WHERE a = $1 AND b = $2
          h2         | SELECT a FROM t WHERE a = ?1 AND b = :name AND c = @p1      | SELECT a FROM t WHERE a = ?1 AND b = :name AND c = @p1
          postgresql | SELECT $body$it's secret$body$, E'a\\'secret', $$secret$$   | SELECT ?, ?, ?
          clickhouse | SELECT "id" FROM t WHERE a = 'it\\'s secret' AND b = 'secret' | SELECT "id" FROM t WHERE a = ? AND b = ?
          mysql      | SELECT `id` FROM t WHERE a = "secret" AND b = 'it\\'s secret' | SELECT `id` FROM t WHERE a = ? AND b = ?
          postgresql | SELECT 1 /* user=somchai */ FROM t WHERE a = 'secret        | SELECT ? FROM t WHERE a = ?
          postgresql | SELECT data #> $1 FROM t                                    | SELECT data #> $1 FROM t
          postgresql | SELECT 1 /* a /* b */ secret */ FROM t                      | SELECT ? FROM t
          oracle.db  | SELECT * FROM t WHERE a = q'[it's secret]' AND b = 1        | SELECT * FROM t WHERE a = ? AND b = ?
          microsoft.sql_server | SELECT [it's] FROM t WHERE a = 'secret'           | SELECT [it's] FROM t WHERE a = ?
          postgresql | SELECT ชื่อ1 FROM t                                          | SELECT ชื่อ1 FROM t
          """)
  void queriesKeepOnlyTheirShape(String system, String sql, String shape) {
    assertThat(Sql.clean(sql, system)).isEqualTo(shape);
  }

  @Test
  void commentsAtTheEndOfALineAreRemoved() {
    assertThat(Sql.clean("SELECT 1 -- secret\n FROM t", "postgresql")).isEqualTo("SELECT ? FROM t");
    assertThat(Sql.clean("SELECT 1 # user=somchai\n FROM t", "mysql")).isEqualTo("SELECT ? FROM t");
  }

  @Test
  void aVeryLongQueryDoesNotHoldUpTheApp() {
    String query = "INSERT INTO t VALUES " + "('x''y', 1), ".repeat(50_000);
    long startedAt = System.nanoTime();
    Sql.clean(query, "postgresql");
    for (String part :
        List.of(
            "a-",
            "token-",
            "token ",
            "token=\\\"",
            "token=[\\",
            "://a:",
            "Duplicate entry '",
            "Value ",
            "for column \"",
            "key violation: \"",
            "\n Detail",
            "[{'")) {
      Message.clean(part.repeat(100_000));
    }
    assertThat(Duration.ofNanos(System.nanoTime() - startedAt)).isLessThan(Duration.ofSeconds(1));
  }

  @ParameterizedTest
  @CsvSource(
      delimiter = '|',
      textBlock =
          """
          select * from public."orders" where id = ?       | SELECT orders
          INSERT INTO orders (id) VALUES (?)               | INSERT orders
          UPDATE ONLY orders SET a = ?                     | UPDATE orders
          CREATE TABLE IF NOT EXISTS orders (id int)       | CREATE orders
          SELECT EXTRACT(HOUR FROM created_at) FROM orders | SELECT orders
          BEGIN                                            | BEGIN
          """)
  void queriesHaveAShortName(String sql, String summary) {
    assertThat(Sql.summaryOf(sql)).isEqualTo(summary);
  }

  @ParameterizedTest
  @CsvSource({
    "https://api.bank.com/charges/tok_9f8e7d6c5b4a?key=secret, https://api.bank.com/charges/:id",
    "https://user:secret@api.bank.com/v1/orders/42, https://api.bank.com/v1/orders/:id",
    "http://localhost:8080, http://localhost:8080",
  })
  void addressesLoseTheirIdsAndTheirQuery(String address, String shape) {
    assertThat(Address.of(URI.create(address)).url()).isEqualTo(shape);
  }

  @Test
  void messagesOfErrorsLoseWhatIsInTheirAddresses() {
    String message =
        "I/O error on GET \"https://api.bank.com/charges/42?key=secret\": password=hunter2";
    assertThat(Message.clean(message))
        .isEqualTo("I/O error on GET \"https://api.bank.com/charges/:id\": password=[Redacted]");
  }

  @ParameterizedTest
  @CsvSource(
      delimiter = '|',
      quoteCharacter = '~',
      textBlock =
          """
          Data would be truncated in column 'email'. Truncated value: 'ada@example.com'.
          Batch entry 0 insert into users (email) values (('ada@example.com')) was aborted: ERROR: x
          could not execute batch [Batch entry 1 insert into users values ('ada@example.com') was aborted: ERROR: too long] [insert into users values (?)]
          """)
  void whatADriverRepeatsOfAQueryIsHidden(String message) {
    assertThat(Message.clean(message)).doesNotContain("ada");
  }
}
