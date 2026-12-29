import static org.assertj.core.api.Assertions.assertThat;

import chat.ChatApp;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.WebSocket;
import java.util.Collections;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.context.ConfigurableApplicationContext;
import testkit.Apps;
import testkit.Client;
import testkit.Client.Answer;
import testkit.Collector;
import testkit.Servers;
import testkit.Trace;

/** What a developer sees of an app with GraphQL, WebSockets and Redis. */
class ChatTest {

  private static ConfigurableApplicationContext app;
  private static Client chat;

  @BeforeAll
  static void start() {
    Servers.need(6379);
    app =
        Apps.measured(
            ChatApp.class,
            "spring.graphql.schema.locations=classpath:chat/",
            "spring.data.redis.timeout=1s");
    chat = Apps.clientOf(app);
  }

  @AfterAll
  static void stop() {
    if (app != null) {
      app.close();
    }
  }

  private static Answer ask(String query) {
    return chat.post("/graphql", "{\"query\":\"" + query + "\"}", "Accept", "application/json");
  }

  @Test
  void tellsOperationsOfGraphQlApart() {
    Trace trace = ask("query Lobby { room(id: 1) { name guests } }").trace();
    assertThat(trace.outline())
        .isEqualTo(
            """
            request query Lobby
              handler Query.room
              handler Room.guests\
            """);
    assertThat(trace.entry().attributes())
        .containsEntry("graphql.operation.type", "query")
        .containsEntry("graphql.operation.name", "Lobby")
        .containsEntry("http.route", "/graphql");
    assertThat(trace.find("Query.room").get("fw.native")).isEqualTo("GraphQL resolver");
    assertThat(ask("mutation { open(name: \\\"Cellar\\\") { id } }").trace().entry().name())
        .isEqualTo("mutation open");
  }

  @Test
  void callsARequestFailedWhenAResolverBroke() {
    Answer answer = ask("{ broken { id } }");
    Trace trace = answer.trace();
    assertThat(answer.status()).isEqualTo(200);
    assertThat(trace.entry().hasFailed()).isTrue();
    assertThat(trace.exceptions()).containsExactly("Query.broken: The door is stuck");
  }

  @Test
  void doesNotCallAnErrorThatTheAppMadeForTheCallerAFailure() {
    Answer answer = ask("{ room(id: 9) { id } }");
    Trace trace = answer.trace();
    assertThat(answer.body()).contains("There is no room 9");
    assertThat(trace.entry().hasFailed()).isFalse();
    assertThat(trace.exceptions()).isEmpty();
  }

  @Test
  void showsCommandsOfRedisWithoutTheirKeys() {
    Trace trace = chat.post("/rooms/1/visits", "").traceWith("INCR");
    assertThat(trace.outline())
        .isEqualTo(
            """
            request POST /rooms/{room}/visits
              handler VisitController.add
                provider Visits.add
                  db INCR\
            """);
    assertThat(trace.find("INCR").attributes())
        .containsEntry("db.system.name", "redis")
        .containsEntry("db.namespace", "0")
        .containsEntry("server.address", "localhost")
        .containsEntry("server.port", "6379")
        .containsEntry("fw.native", "Lettuce")
        .doesNotContainKey("db.query.text");
  }

  @Test
  void showsCommandsOfRedisThatAreSentTogetherAsOne() {
    // Redis answers some before the app has sent the next one
    int all = 500;
    Trace trace = chat.post("/visits", Collections.nCopies(all, "1").toString()).trace();
    assertThat(trace.spans()).anyMatch(span -> span.name().matches("PIPELINE \\d+"));
    assertThat(trace.spans()).hasSizeLessThan(all / 2);
  }

  @Test
  void showsEachCommandOfRedisThatWaitedForTheOneBefore() {
    // The app gets an answer a moment before the SDK does, so it takes many to notice
    String rooms = Collections.nCopies(500, "1").toString();
    Trace trace = chat.post("/visits/one-by-one", rooms).traceWith("INCR");
    assertThat(trace.spans()).filteredOn(span -> span.name().startsWith("PIPELINE")).isEmpty();
  }

  @Test
  void saysWhyRedisRefusedACommand() {
    Trace trace = chat.post("/rooms/1/confusion", "").traceWith("LPUSH");
    assertThat(trace.find("LPUSH").hasFailed()).isTrue();
    assertThat(trace.exceptions())
        .hasSize(1)
        .first()
        .asString()
        .startsWith("Visits.confuse: WRONGTYPE");
  }

  @Test
  void showsACommandThatRedisNeverAnswered() {
    Trace trace = chat.get("/visits/next").traceWith("BLPOP");
    assertThat(trace.find("BLPOP").hasFailed()).isTrue();
    assertThat(trace.find("BLPOP").milliseconds()).isBetween(900.0, 3_000.0);
    assertThat(trace.exceptions()).contains("Visits.next: Command timed out after 1 second(s)");
  }

  @Test
  void makesAJobOfEachMessageOverAWebSocket() throws Exception {
    Talk talk = Talk.with("/echo");
    talk.say("hello");
    Trace handled = Collector.SHARED.traceOf("WS /echo");
    assertThat(handled.entry().get("fw.native")).isEqualTo("WebSocketHandler");
    assertThat(handled.entry().get("fw.module")).isEqualTo("chat");
    assertThat(talk.answer()).isEqualTo("hello");
    talk.say("boom");
    assertThat(Collector.SHARED.traceOf("Echo.afterConnectionClosed").entry().hasFailed())
        .isFalse();
    assertThat(Collector.SHARED.spans)
        .anyMatch(span -> span.name().equals("WS /echo") && span.hasFailed());
  }

  @Test
  void makesAJobOfEachMessageOverStomp() throws Exception {
    Talk talk = Talk.with("/stomp");
    talk.say("CONNECT\naccept-version:1.2\n\n\0");
    assertThat(talk.answer()).startsWith("CONNECTED");
    talk.say("SEND\ndestination:/app/rooms/1/say\n\nhello\0");
    assertThat(Collector.SHARED.traceOf("TalkController.say").outline())
        .isEqualTo(
            """
            job WS /rooms/{room}/say
              handler TalkController.say
                provider Visits.add
                  db INCR\
            """);
  }

  @Test
  void stillMeasuresRequestsToAControllerThatHandlesMessagesToo() {
    Answer answer = chat.get("/rules");
    assertThat(answer.body()).isEqualTo("Be kind");
    assertThat(answer.trace().outline())
        .isEqualTo("request GET /rules\n  handler TalkController.rules");
  }

  /** A client of a WebSocket. */
  private static final class Talk implements WebSocket.Listener {

    private final CompletableFuture<String> answer = new CompletableFuture<>();
    private WebSocket socket;

    static Talk with(String path) throws Exception {
      Talk talk = new Talk();
      talk.socket =
          HttpClient.newHttpClient()
              .newWebSocketBuilder()
              .buildAsync(URI.create(chat.address().replace("http", "ws") + path), talk)
              .get(5, TimeUnit.SECONDS);
      return talk;
    }

    void say(String text) throws Exception {
      socket.sendText(text, true).get(5, TimeUnit.SECONDS);
    }

    String answer() throws Exception {
      return answer.get(5, TimeUnit.SECONDS);
    }

    @Override
    public CompletionStage<?> onText(WebSocket from, CharSequence text, boolean isLast) {
      answer.complete(text.toString());
      from.request(1);
      return null;
    }
  }
}
