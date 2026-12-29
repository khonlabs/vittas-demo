package attic;

import attic.Doors.Creak;
import attic.Doors.Inspector;
import attic.Doors.Later;
import attic.Doors.Slam;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseBody;
import org.springframework.web.context.request.async.WebAsyncTask;

@Controller
class DoorController {

  record Prices(Map<String, Integer> prices) {}

  private final Inspector inspector;
  private final AtomicInteger drafts;

  DoorController(Inspector inspector, AtomicInteger drafts) {
    this.inspector = inspector;
    this.drafts = drafts;
  }

  @GetMapping("/doors")
  @ResponseBody
  String doors() {
    return inspector.bodies() + " bodies, " + drafts + " drafts";
  }

  @GetMapping("/later")
  Later later() {
    return new Later("now");
  }

  @GetMapping("/creak")
  String creak() {
    throw new Creak();
  }

  @GetMapping("/slam")
  String slam() {
    throw new Slam();
  }

  @GetMapping("/stairs/up")
  String up() {
    return "forward:/landing";
  }

  @GetMapping("/landing")
  @ResponseBody
  String landing() {
    return "landing";
  }

  @GetMapping("/seen")
  @ResponseBody
  String seen() {
    String all = String.join(", ", Doors.SEEN);
    Doors.SEEN.clear();
    return all;
  }

  @GetMapping("/leave")
  String leave() {
    return "redirect:/welcome/Ada-Lovelace?token=s3cret";
  }

  @PostMapping("/prices")
  @ResponseBody
  String prices(@RequestBody Prices prices) {
    return "ok";
  }

  @GetMapping("/files/**")
  ResponseEntity<String> files() {
    return ResponseEntity.notFound().build();
  }

  @GetMapping("/german")
  void german(HttpServletResponse response) throws IOException {
    response.setLocale(Locale.GERMANY);
    response.setContentType("text/plain;charset=UTF-8");
    response.getWriter().printf("%,.2f", 1234.5);
    response.getWriter().println();
  }

  @GetMapping("/again")
  void again(HttpServletResponse response) throws IOException {
    response.setContentType("text/plain;charset=ISO-8859-1");
    response.getWriter().print("half");
    response.reset();
    response.setContentType("text/plain;charset=UTF-8");
    response.getWriter().print("ราคา");
  }

  @GetMapping("/bytes")
  void bytes(HttpServletResponse response) throws IOException {
    response.getOutputStream().print("abc");
    response.getOutputStream().println("é");
    response.getOutputStream().print(1.5);
  }

  @GetMapping("/elsewhere")
  void elsewhere(HttpServletResponse response) throws IOException {
    response.getWriter().write("0123456789");
    response.sendRedirect("/landing");
  }

  @GetMapping("/asleep")
  @ResponseBody
  WebAsyncTask<String> asleep() {
    return new WebAsyncTask<>(
        30L,
        () -> {
          Thread.sleep(200);
          return "late";
        });
  }
}
