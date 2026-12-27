package bank;

import java.security.Principal;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
class AccountController {

  @GetMapping("/rates")
  int rates() {
    return 3;
  }

  @GetMapping("/account")
  String account(Principal owner) {
    return owner.getName();
  }

  @GetMapping("/vault")
  @PreAuthorize("hasRole('MANAGER')")
  String vault() {
    return "gold";
  }
}
