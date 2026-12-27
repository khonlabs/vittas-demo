import static org.assertj.core.api.Assertions.assertThat;

import forecast.ForecastApp;
import java.io.IOException;
import java.net.ServerSocket;
import org.junit.jupiter.api.Test;
import org.springframework.context.ConfigurableApplicationContext;
import testkit.Apps;
import testkit.Client;
import testkit.Client.Answer;

/** What a developer sees of clients that Spring makes from an interface. */
class HttpInterfaceTest {

  @Test
  void showsRequestsOfTheClientsThatSpringMakes() throws IOException {
    int port = freePort();
    String address = "http://localhost:" + port;
    try (ConfigurableApplicationContext app =
        Apps.measured(
            ForecastApp.class,
            "server.port=" + port,
            "spring.http.serviceclient.weather.base-url=" + address,
            "spring.http.serviceclient.wind.base-url=" + address)) {
      Answer answer = new Client(address).get("/forecast");
      assertThat(answer.body()).isEqualTo("calm in bangkok and calm in bangkok");
      assertThat(answer.trace().outline())
          .isEqualTo(
              """
              request GET /forecast
                handler ForecastController.forecast
                  external GET localhost:%1$d/weather/bangkok
                    request GET /weather/{city}
                      handler ForecastController.other
                  external GET localhost:%1$d/wind/bangkok
                    request GET /wind/{city}
                      handler ForecastController.other\
              """
                  .formatted(port));
    }
  }

  /** The clients need the address before the app has one. */
  private static int freePort() throws IOException {
    try (ServerSocket socket = new ServerSocket(0)) {
      return socket.getLocalPort();
    }
  }
}
