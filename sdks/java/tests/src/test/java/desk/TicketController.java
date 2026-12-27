package desk;

import io.github.khonlabs.vitthas.Counter;
import io.github.khonlabs.vitthas.Histogram;
import io.github.khonlabs.vitthas.Vitthas;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
class TicketController {

  private static final Logger LOG = LoggerFactory.getLogger(TicketController.class);

  /** Made long before the SDK starts. */
  private static final Counter OPENED = Vitthas.counter("tickets.opened");

  private static final Histogram LENGTH =
      Vitthas.histogram("tickets.length", "{character}", "How much people write");

  TicketController() {
    Vitthas.gauge("tickets.waiting", () -> 3);
  }

  @PostMapping("/tickets")
  String open(@RequestBody String text) {
    OPENED.add(1, Map.of("plan", "free"));
    LENGTH.record(text.length());
    MDC.put("desk", "north");
    LOG.atInfo()
        .addKeyValue("ticket", 7)
        .addKeyValue("password", text)
        .log("Opened {}", "a ticket");
    MDC.clear();
    return "opened";
  }

  @PostMapping("/letters")
  String letters(@RequestBody String text) {
    Vitthas.trace("count the letters", () -> LENGTH.record(text.length()));
    return "counted";
  }

  @PostMapping("/log")
  String log(@RequestBody String text) {
    LOG.warn(text);
    return "written";
  }

  /** Something went wrong, and nobody but the log is told. */
  @GetMapping("/quiet")
  String quiet() {
    LOG.error("The printer does not answer", new IllegalStateException("Out of paper"));
    return "done";
  }

  /** Nothing in the app catches it, so the server writes about it to the log. */
  @GetMapping("/loud")
  String loud() {
    throw new IllegalStateException("The desk is on fire");
  }

  /** Answers by itself, without letting Spring see the exception. */
  @GetMapping("/caught")
  ResponseEntity<String> caught(@RequestParam int status) {
    try {
      throw new IllegalStateException("The drawer is stuck");
    } catch (IllegalStateException thrown) {
      Vitthas.recordError(thrown);
      return ResponseEntity.status(status).body("sorry");
    }
  }

  @GetMapping("/invoice")
  String invoice() throws InterruptedException {
    return Vitthas.trace(
        "render the invoice",
        () -> {
          Vitthas.trace("load the logo", () -> Thread.sleep(2));
          return "invoice";
        });
  }

  /** Sends a message through something that the SDK does not know. */
  @GetMapping("/hand-over")
  String handOver() {
    Map<String, String> message = Vitthas.headers();
    new Thread(() -> Vitthas.job("night shift", message, () -> LOG.info("Took over"))).start();
    return "handed over";
  }

  @GetMapping("/thread")
  String thread() {
    new Thread(Vitthas.wrap(() -> LOG.info("Still the same request"))).start();
    return "started";
  }
}
