package shop;

import java.util.Map;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.stereotype.Service;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

@SpringBootApplication
public class Shop {

  public static void main(String[] args) {
    SpringApplication.run(Shop.class, args);
  }

  @Service
  static class OrderService {
    Map<String, Integer> find(int id) throws InterruptedException {
      Thread.sleep(20);
      return Map.of("id", id);
    }
  }

  @RestController
  record OrderController(OrderService orders) {
    @GetMapping("/orders/{id}")
    Map<String, Integer> find(@PathVariable int id) throws InterruptedException {
      return orders.find(id);
    }
  }
}
