package attic;

import attic.Phones.SignedClient;
import io.github.khonlabs.vittas.Vittas;
import jakarta.servlet.http.HttpServletRequest;
import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse.BodyHandlers;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestTemplate;
import org.springframework.web.reactive.function.client.WebClient;

/** Asks itself for the trace that each client passes on. */
@RestController
class PhoneController {

  /** The app decided this one, so nobody else may change it. */
  private static final String OWN = "00-11111111111111111111111111111111-2222222222222222-01";

  private final SignedClient signed;
  private final RestTemplate template;
  private final RestClient client;
  private final WebClient reactive;

  PhoneController(
      SignedClient signed, RestTemplate template, RestClient client, WebClient reactive) {
    this.signed = signed;
    this.template = template;
    this.client = client;
    this.reactive = reactive;
    ((SimpleClientHttpRequestFactory) template.getRequestFactory()).setReadTimeout(5_000);
  }

  @GetMapping(path = "/caller", produces = MediaType.TEXT_PLAIN_VALUE)
  String caller(@RequestHeader String traceparent) {
    return traceparent;
  }

  @GetMapping(path = "/call/{phone}", produces = MediaType.TEXT_PLAIN_VALUE)
  String call(@PathVariable String phone, HttpServletRequest request) throws Exception {
    String address = "http://localhost:" + request.getLocalPort() + "/caller";
    return switch (phone) {
      case "template" -> {
        HttpHeaders headers = new HttpHeaders();
        headers.set("traceparent", OWN);
        yield template
            .exchange(address, HttpMethod.GET, new HttpEntity<>(headers), String.class)
            .getBody();
      }
      case "client" ->
          client.get().uri(address).header("traceparent", OWN).retrieve().body(String.class);
      case "reactive" ->
          reactive
              .get()
              .uri(address)
              .header("traceparent", OWN)
              .retrieve()
              .bodyToMono(String.class)
              .block();
      case "without" -> client.get().uri(address).retrieve().body(String.class);
      case "queue" -> Vittas.headers().get("traceparent");
      default ->
          signed
              .send(
                  HttpRequest.newBuilder(URI.create(address)).header("traceparent", OWN).build(),
                  BodyHandlers.ofString())
              .body();
    };
  }
}
