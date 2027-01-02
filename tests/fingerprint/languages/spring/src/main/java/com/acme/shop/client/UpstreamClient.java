package com.acme.shop.client;

import java.time.Duration;
import java.util.Map;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

@Component
public class UpstreamClient {
  private final RestClient client;

  public UpstreamClient(RestClient.Builder builder) {
    var factory = new JdkClientHttpRequestFactory();
    factory.setReadTimeout(Duration.ofMillis(400));
    this.client = builder.requestFactory(factory).build();
  }

  public boolean isTemporary(int status) { //v2
    return status >= 502; //v2
  } //v2

  public Map<?, ?> getJson(String url) {
    return client
        .get()
        .uri(url)
        .header("accept", "application/json") //v2
        .retrieve()
        .body(Map.class);
  }
}
