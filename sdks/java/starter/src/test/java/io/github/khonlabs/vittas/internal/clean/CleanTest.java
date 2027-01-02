package io.github.khonlabs.vittas.internal.clean;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.File;
import java.io.IOException;
import java.lang.management.ManagementFactory;
import java.lang.management.ThreadMXBean;
import java.net.URI;
import java.time.Duration;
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

  static Stream<Arguments> errors() throws IOException {
    return examplesOf("errors");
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
  @MethodSource("errors")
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
  void textThatWasCutAfterABackslashIsAValue() {
    assertThat(Sql.clean("SELECT a FROM t WHERE a = 'secret\\", "mysql"))
        .isEqualTo("SELECT a FROM t WHERE a = ?");
    assertThat(Sql.clean("SELECT a FROM t WHERE a = E'secret\\", "postgresql"))
        .isEqualTo("SELECT a FROM t WHERE a = ?");
  }

  @Test
  void commentsAtTheEndOfALineAreRemoved() {
    assertThat(Sql.clean("SELECT 1 -- secret\n FROM t", "postgresql")).isEqualTo("SELECT ? FROM t");
    assertThat(Sql.clean("SELECT 1 # user=somchai\n FROM t", "mysql")).isEqualTo("SELECT ? FROM t");
  }

  /** Parts that lead a careless pattern to read the rest of the text again from each of them. */
  static Stream<String> repeated() throws IOException {
    JsonNode inEveryLanguage =
        new ObjectMapper().readTree(new File("../../cleaning.json")).get("repeated");
    return Stream.concat(
        inEveryLanguage.valueStream().map(JsonNode::asText),
        Stream.of(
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
            "\n  Detail",
            "ERREUR: a\n",
            "[select ",
            "Text '",
            "404 Not Found: ",
            "rejected value [",
            " with value [",
            "Unrecognized token '",
            "Invalid property '",
            "No static resource ",
            "[{'"));
  }

  @ParameterizedTest
  @MethodSource("repeated")
  void aVeryLongTextDoesNotHoldUpTheApp(String part) {
    String text = part.repeat(1_000_000 / part.length());
    assertThat(processorTimeOf(() -> Message.clean(text))).isLessThan(Duration.ofMillis(400));
  }

  @Test
  void aVeryLongQueryDoesNotHoldUpTheApp() {
    String query = "INSERT INTO t VALUES " + "('x''y', 1), ".repeat(50_000);
    assertThat(processorTimeOf(() -> Sql.clean(query, "postgresql")))
        .isLessThan(Duration.ofMillis(400));
  }

  /** What else runs on the machine doesn't count. */
  private static Duration processorTimeOf(Runnable work) {
    ThreadMXBean threads = ManagementFactory.getThreadMXBean();
    long before = threads.getCurrentThreadCpuTime();
    work.run();
    return Duration.ofNanos(threads.getCurrentThreadCpuTime() - before);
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

  /** What the caller sent is always {@code ada@x.com 7}. */
  static Stream<Arguments> messagesOfJava() {
    return Stream.of(
            """
            ERREUR: la valeur existe\\n  Détail : Clé (email)=(ada@x.com 7) existe déjà. => ERREUR: la valeur existe
            エラー: 重複\\n  詳細: キー (email)=(ada@x.com 7) は既に存在 => エラー: 重複
            ОШИБКА: повтор\\n  Подробности: Ключ "(email)=(ada@x.com 7)" уже есть => ОШИБКА: повтор
            could not run [ERROR: a\\n  Detail: ada@x.com 7] [insert into t values (?)] => could not run [ERROR: a
            Callback; bad SQL grammar [select * from t where a = 'ada@x.com 7'] => Callback; bad SQL grammar [select * from t where a = ?]
            failed: Callback; bad SQL grammar [selct * from t where a = 'ada@x.com 7']] with root cause => failed: Callback; bad SQL grammar [selct * from t where a = ?]] with root cause
            Callback; SQL [insert into t values ('ada@x.com 7')]; ERROR: x => Callback; SQL [insert into t values (?)]; ERROR: x
            Bad value for type int : ada@x.com 7 => Bad value for type int : ?
            Unterminated string literal started at position 34 in SQL select 'ada@x.com 7. Expected  char => Unterminated string literal started at position 34 in SQL ?
            ERROR: time zone "ada@x.com 7" not recognized => ERROR: time zone "?" not recognized
            ERR unknown command 'NOPE', with args beginning with: 'ada@x.com 7' => ERR unknown command 'NOPE', with args beginning with: ?
            For input string: "ada@x.com 7" => For input string: "?"
            For input string: "ada@x.com 7" under radix 16 => For input string: "?" under radix 16
            Invalid UUID string: ada@x.com 7 => Invalid UUID string: ?
            No enum constant shop.Order.Kind.ada@x.com 7 => No enum constant shop.Order.?
            Text 'ada@x.com 7' could not be parsed at index 0 => Text '?' could not be parsed at index 0
            Unparseable date: "ada@x.com 7" => Unparseable date: "?"
            Unknown time-zone ID: ada@x.com 7 => Unknown time-zone ID: ?
            no protocol: ada@x.com 7 => no protocol: ?
            Illegal character in path at index 9: http://x/ ada@x.com 7 => Illegal character in path at index 9: ?
            Unclosed group near index 11\\nada@x.com 7( => Unclosed group near index 11\\n?
            Duplicate key ada@x.com 7 (attempted merging values ada@x.com 7 and 8) => Duplicate key ? (attempted merging values ?)
            Unrecognized token 'ada@x.com 7': was expecting (JSON String) => Unrecognized token '?': was expecting (JSON String)
            Unrecognized field "ada@x.com 7" (class shop.Order), not marked as ignorable => Unrecognized field "?" (class shop.Order), not marked as ignorable
            Cannot deserialize value of type `int` from String "ada@x.com 7": not a valid `int` value => Cannot deserialize value of type `int` from String "?": not a valid `int` value
            not valid (through reference chain: java.util.LinkedHashMap["ada@x.com 7"]) => not valid (through reference chain: ?)
            on field 'age': rejected value [ada@x.com 7]; codes [typeMismatch] => on field 'age': rejected value [?]; codes [typeMismatch]
            Failed to convert from type [java.lang.String] to type [shop.Kind] for value [ada@x.com 7] => Failed to convert from type [java.lang.String] to type [shop.Kind] for value [?]
            Invalid boolean value [ada@x.com 7] => Invalid boolean value [?]
            Invalid property 'email[ada@x.com 7]' of bean class [shop.Form]: 'email[ada@x.com 7]' is no list => Invalid property '?' of bean class [shop.Form]
            Could not parse 'Accept' header [ada@x.com 7]: Invalid mime type "ada@x.com 7": does not contain '/' => Could not parse 'Accept' header [?]: Invalid mime type "?": does not contain '/'
            Content-Type 'text/ada@x.com 7' is not supported => Content-Type '?' is not supported
            No static resource users/ada@x.com. => No static resource users/:id.
            No static resource favicon.ico. => No static resource favicon.ico.
            404 Not Found: "{"error":"no ada@x.com 7"}" => 404 Not Found: "?"
            500 Internal Server Error on GET request for "http://stock/items": "ada@x.com 7" => 500 Internal Server Error on GET request for "http://stock/items": "?"
            Parameter [page] with value [%zzada@x.com 7] has been ignored. => Parameter [page] with value [?] has been ignored.
            Order 7 of shop: could not be paid at index 3 => Order 7 of shop: could not be paid at index 3
            Two things went wrong:\\n  the printer: no paper => Two things went wrong:\\n  the printer: no paper
            """
                .split("\n"))
        .map(line -> line.replace("\\n", "\n").split(" => "))
        .map(parts -> Arguments.of(parts[0], parts[1]));
  }

  @ParameterizedTest
  @MethodSource("messagesOfJava")
  void whatALibraryRepeatsOfTheInputIsHidden(String message, String shape) {
    assertThat(Message.clean(message)).isEqualTo(shape);
  }
}
