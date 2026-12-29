import static org.assertj.core.api.Assertions.assertThat;

import bank.BankApp;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.context.ConfigurableApplicationContext;
import testkit.Apps;
import testkit.Client;
import testkit.Client.Answer;
import testkit.Span;
import testkit.Trace;

/** An app with Spring Security. */
class SecurityTest {

  private static ConfigurableApplicationContext app;
  private static ConfigurableApplicationContext plain;
  private static Client bank;

  @BeforeAll
  static void start() {
    app = Apps.measured(BankApp.class, Apps.WITH_LOGIN);
    plain = Apps.plain(BankApp.class, Apps.WITH_LOGIN);
    bank = Apps.clientOf(app);
    // The first request loads many classes, which makes filters slow that do nothing
    bank.get("/account", "Authorization", "MANAGER");
  }

  @AfterAll
  static void stop() {
    app.close();
    plain.close();
  }

  /** The filters of Spring itself are only sent when they took a while or answered. */
  private static List<String> namesIn(Answer answer) {
    return answer.trace().spans().stream().map(Span::name).toList();
  }

  @Test
  void showsWhatTheAppAddedToTheChecks() {
    Trace trace = bank.get("/account", "Authorization", "MANAGER").trace();
    Span filter = trace.find("TokenFilter");
    assertThat(filter.attributes())
        .containsEntry("fw.layer", "guard")
        .containsEntry("fw.native", "Spring Security filter")
        .containsEntry("fw.module", "bank");
    assertThat(filter.parentId()).isEqualTo(trace.entry().id());
    assertThat(filter.end()).isLessThan(trace.find("AccountController.account").start());
  }

  @Test
  void showsWhichCheckRejectedACaller() {
    Answer answer = bank.get("/account");
    assertThat(answer.status()).isEqualTo(401);
    Trace trace = answer.trace();
    assertThat(trace.find("AuthorizationFilter").layer()).isEqualTo("guard");
    assertThat(trace.entry().name()).isEqualTo("GET /account");
    assertThat(trace.entry().hasFailed()).isFalse();
    assertThat(trace.exceptions()).isEmpty();
  }

  @Test
  void doesNotCountAMissingRoleAsAFailure() {
    Answer answer = bank.get("/vault", "Authorization", "CUSTOMER");
    assertThat(answer.status()).isEqualTo(403);
    assertThat(answer.trace().exceptions()).isEmpty();
    assertThat(answer.trace().entry().hasFailed()).isFalse();
    assertThat(bank.get("/vault", "Authorization", "MANAGER").body()).isEqualTo("gold");
  }

  @Test
  void recordsACheckThatBroke() {
    Trace trace = bank.get("/account", "Authorization", "broken").trace();
    assertThat(trace.entry().hasFailed()).isTrue();
    assertThat(trace.exceptions()).containsExactly("TokenFilter: The keys of the bank are gone");
  }

  @Test
  void leavesOutTheChecksThatDidNothing() {
    assertThat(namesIn(bank.get("/rates"))).hasSizeLessThan(8);
  }

  @ParameterizedTest
  @CsvSource({
    "/rates,",
    "/account,",
    "/account,MANAGER",
    "/account,broken",
    "/vault,CUSTOMER",
    "/vault,MANAGER",
    "/nothing,MANAGER"
  })
  void answersTheSameAsWithoutTheSdk(String path, String token) {
    String[] headers = token == null ? new String[0] : new String[] {"Authorization", token};
    assertThat(describe(bank.get(path, headers)))
        .isEqualTo(describe(Apps.clientOf(plain).get(path, headers)));
  }

  private static String describe(Answer answer) {
    return answer.status()
        + " "
        + answer.headers().keySet()
        + answer.body().replaceAll("\"timestamp\":\"[^\"]*\"", "");
  }

  @Test
  void letsSpringSecurityCountItsOwnChecks() {
    assertThat(countedIn(app)).isEqualTo(countedIn(plain));
  }

  /** What Spring counted for one request, up to what it does after the caller has the answer. */
  private static Set<String> countedIn(ConfigurableApplicationContext app) {
    BankApp.Counted counted = app.getBean(BankApp.Counted.class);
    counted.clear();
    Apps.clientOf(app).get("/vault", "Authorization", "MANAGER");
    counted.await("spring.security.filterchains security filterchain after");
    return counted.names();
  }
}
