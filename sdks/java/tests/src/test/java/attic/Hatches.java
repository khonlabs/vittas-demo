package attic;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.stereotype.Service;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.function.RouterFunction;
import org.springframework.web.servlet.function.RouterFunctions;
import org.springframework.web.servlet.function.ServerResponse;

/** Routes with something around them, and a controller that gives away its service. */
@Configuration
class Hatches {

  @Service
  static class Latch {
    String lift() throws InterruptedException {
      Thread.sleep(3);
      return "open";
    }
  }

  @RestController
  record LatchController(Latch latch) {
    @GetMapping("/latch")
    String open() throws InterruptedException {
      return latch.lift();
    }
  }

  @Bean
  RouterFunction<ServerResponse> hatch() {
    return RouterFunctions.route()
        .GET(
            "/hatch/{id}",
            request -> {
              Thread.sleep(3);
              return ServerResponse.ok().body(request.pathVariable("id"));
            })
        .filter((request, next) -> next.handle(request))
        .build();
  }
}
