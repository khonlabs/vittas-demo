package shop;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/orders")
public class OrderController {

  private static final Logger LOG = LoggerFactory.getLogger(OrderController.class);

  @GetMapping
  List<Order> list(@RequestParam(defaultValue = "1") @Max(100) int page) {
    return List.of(new Order(page, 3, "ada@example.com"));
  }

  @GetMapping("/{id}")
  Order get(@PathVariable int id) {
    LOG.info("Loading order {}", id);
    if (id == 404) {
      throw new ResponseStatusException(HttpStatus.NOT_FOUND, "There is no order 404");
    }
    if (id == 409) {
      throw new OutOfStock(id);
    }
    if (id == 500) {
      throw new IllegalStateException("The printer is on fire", new RuntimeException("No paper"));
    }
    return new Order(id, 3, "ada@example.com");
  }

  @PostMapping
  @ResponseStatus(HttpStatus.CREATED)
  Order create(@Valid @RequestBody CreateOrder order, @CurrentUser String user) {
    return new Order(1, order.amount(), user);
  }

  @PutMapping("/{id}")
  ResponseEntity<Void> replace(
      @PathVariable int id, @RequestHeader("X-Version") int version, @RequestBody Order order) {
    return ResponseEntity.noContent().build();
  }
}
