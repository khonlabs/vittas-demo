package shop;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

/** Asks another service in every way that Spring has. */
@RestController
class StockController {

  private final Warehouse warehouse;

  StockController(Warehouse warehouse) {
    this.warehouse = warehouse;
  }

  @GetMapping("/stock/{client}/{part}")
  String stock(@PathVariable String client, @PathVariable String part) {
    return warehouse.ask(client, "/status/" + part + "?key=hidden");
  }
}
