package shop;

import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/purchases")
class CheckoutController {

  private final CheckoutService checkout;
  private final Reports reports;

  CheckoutController(CheckoutService checkout, Reports reports) {
    this.checkout = checkout;
    this.reports = reports;
  }

  @PostMapping
  Purchase place(@RequestParam String email, @RequestParam int amount) throws InterruptedException {
    return checkout.place(email, amount);
  }

  @GetMapping("/{email}")
  Purchase find(@PathVariable String email) {
    return checkout.find(email);
  }

  @GetMapping("/total")
  int total() {
    return reports.total();
  }

  @PostMapping("/import")
  int importMany() {
    return reports.importMany();
  }

  @GetMapping("/broken")
  int broken() {
    return reports.broken();
  }

  @ExceptionHandler(DataIntegrityViolationException.class)
  @ResponseStatus(HttpStatus.CONFLICT)
  String taken() {
    return "This email is already taken";
  }
}
