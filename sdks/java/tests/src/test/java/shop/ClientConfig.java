package shop;

import java.net.http.HttpClient;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestTemplate;

@Configuration
class ClientConfig {

  @Bean
  RestClient warehouseClient() {
    return RestClient.create();
  }

  @Bean
  RestTemplate warehouseTemplate() {
    return new RestTemplate();
  }

  @Bean
  HttpClient javaClient() {
    return HttpClient.newHttpClient();
  }
}
