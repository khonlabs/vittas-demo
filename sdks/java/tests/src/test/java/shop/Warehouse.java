package shop;

import io.github.khonlabs.vitthas.Vitthas;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse.BodyHandlers;
import org.springframework.context.ApplicationContext;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestTemplate;
import org.springframework.web.reactive.function.client.WebClient;

@Service
class Warehouse {

  /** Spring does not know this one. */
  private static final HttpClient OWN = Vitthas.trace(HttpClient.newHttpClient());

  private final ApplicationContext app;
  private final RestClient made;
  private final RestClient bean;
  private final RestTemplate template;
  private final WebClient reactive;
  private final HttpClient java;

  Warehouse(
      ApplicationContext app,
      RestClient.Builder builder,
      RestClient bean,
      RestTemplate template,
      WebClient.Builder reactive,
      HttpClient java) {
    this.app = app;
    this.made = builder.defaultHeader("X-Shop", "yes").build();
    this.bean = bean;
    this.template = template;
    this.reactive = reactive.build();
    this.java = java;
  }

  String ask(String client, String path) {
    String address =
        "http://localhost:" + app.getEnvironment().getProperty("local.server.port") + path;
    return switch (client) {
      case "made" -> made.get().uri(address).retrieve().body(String.class);
      case "bean" -> bean.get().uri(address).retrieve().body(String.class);
      case "template" -> template.getForObject(address, String.class);
      case "reactive" -> reactive.get().uri(address).retrieve().bodyToMono(String.class).block();
      case "java" -> ask(java, address);
      case "own" -> ask(OWN, address);
      case "async" ->
          java.sendAsync(
                  HttpRequest.newBuilder(URI.create(address)).build(), BodyHandlers.ofString())
              .join()
              .body();
      default -> made.get().uri("http://localhost:1/closed").retrieve().body(String.class);
    };
  }

  private static String ask(HttpClient client, String address) {
    try {
      return client
          .send(HttpRequest.newBuilder(URI.create(address)).build(), BodyHandlers.ofString())
          .body();
    } catch (Exception thrown) {
      throw new IllegalStateException(thrown);
    }
  }
}
