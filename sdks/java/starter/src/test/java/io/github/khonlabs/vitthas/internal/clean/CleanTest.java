package io.github.khonlabs.vitthas.internal.clean;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.time.Duration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

class CleanTest {

  @ParameterizedTest
  @CsvSource(
      delimiter = '|',
      quoteCharacter = '~',
      textBlock =
          """
          login with password=hunter2 failed               | login with password=[Redacted] failed
          {"apiKey":"sk_live_1","plan":"pro"}              | {"apiKey":[Redacted],"plan":"pro"}
          { dbPassword: 'a b c', port: 5432 }              | { dbPassword: [Redacted], port: 5432 }
          Authorization: Bearer eyJhbGciOi.x.y sent        | Authorization: [Redacted] sent
          GET /cb?token=abc&state=1                        | GET /cb?token=[Redacted]&state=1
          connecting to postgres://app:s3cret@db:5432/shop | connecting to postgres://app:[Redacted]@db:5432/shop
          order 42 was paid                                | order 42 was paid
          the token has expired                            | the token has expired
          used 512 tokens, tokens: 512                     | used 512 tokens, tokens: 512
          listening on http://localhost:3000/orders        | listening on http://localhost:3000/orders
          """)
  void secretsInTextAreHidden(String text, String hidden) {
    assertThat(Secrets.hide(text)).isEqualTo(hidden);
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
          mysql      | SELECT `id` FROM t WHERE a = "secret" AND b = 'it\\'s secret' | SELECT `id` FROM t WHERE a = ? AND b = ?
          postgresql | SELECT 1 /* user=somchai */ FROM t WHERE a = 'secret        | SELECT ? FROM t WHERE a = ?
          postgresql | SELECT data #> $1 FROM t                                    | SELECT data #> $1 FROM t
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
    Secrets.hide("a-".repeat(100_000));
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
    assertThat(Address.cleanMessage(message))
        .isEqualTo("I/O error on GET \"https://api.bank.com/charges/:id\": password=[Redacted]");
  }
}
