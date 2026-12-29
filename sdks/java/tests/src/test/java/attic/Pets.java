package attic;

import jakarta.validation.constraints.Positive;
import org.springframework.stereotype.Service;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** Controllers that share the methods of the class above them. */
abstract class Pets {

  @GetMapping
  String list() throws InterruptedException {
    Thread.sleep(2);
    return getClass().getSimpleName();
  }

  @RestController
  @RequestMapping("/cats")
  static class Cats extends Pets {}

  @RestController
  @RequestMapping("/dogs")
  static class Dogs extends Pets {

    private final Kitchen kitchen;

    Dogs(Kitchen kitchen) {
      this.kitchen = kitchen;
    }

    /** What the caller sent was fine, so this one is a mistake of the app. */
    @GetMapping("/fed")
    String feed() {
      kitchen.serve(-1);
      return "fed";
    }
  }

  @Service
  @Validated
  static class Kitchen {
    void serve(@Positive int bowls) {}
  }
}
