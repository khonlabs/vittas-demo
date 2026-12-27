package forecast;

import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.service.annotation.GetExchange;
import org.springframework.web.service.registry.HttpServiceGroup;
import org.springframework.web.service.registry.ImportHttpServices;

/** Asks another service through interfaces, which Spring makes the clients for. */
@SpringBootApplication
@ImportHttpServices(group = "weather", types = ForecastApp.Weather.class)
@ImportHttpServices(
    group = "wind",
    types = ForecastApp.Wind.class,
    clientType = HttpServiceGroup.ClientType.WEB_CLIENT)
public class ForecastApp {

  interface Weather {
    @GetExchange("/weather/{city}")
    String in(@PathVariable String city);
  }

  interface Wind {
    @GetExchange("/wind/{city}")
    String in(@PathVariable String city);
  }

  @RestController
  record ForecastController(Weather weather, Wind wind) {

    @GetMapping("/forecast")
    String forecast() {
      return weather.in("bangkok") + " and " + wind.in("bangkok");
    }

    /** This app also plays the other service. */
    @GetMapping({"/weather/{city}", "/wind/{city}"})
    String other(@PathVariable String city) {
      return "calm in " + city;
    }
  }
}
