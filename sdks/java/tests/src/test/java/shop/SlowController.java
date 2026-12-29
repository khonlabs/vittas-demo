package shop;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.CompletableFuture;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.context.request.async.DeferredResult;
import org.springframework.web.servlet.ModelAndView;
import org.springframework.web.servlet.View;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

/** Every way in which a controller can answer, other than with an object. */
@RestController
public class SlowController {

  @GetMapping("/callable")
  Callable<String> callable() {
    return () -> {
      Slow.work();
      return "done";
    };
  }

  @GetMapping("/future")
  CompletableFuture<String> future() {
    return CompletableFuture.supplyAsync(() -> {
      Slow.work();
      return "done";
    });
  }

  @GetMapping("/broken-future")
  CompletableFuture<String> brokenFuture() {
    return CompletableFuture.supplyAsync(() -> {
      Slow.work();
      throw new IllegalStateException("The thread is gone");
    });
  }

  @GetMapping("/too-late")
  DeferredResult<String> tooLate() {
    return new DeferredResult<>(20L);
  }

  @GetMapping("/events")
  SseEmitter events() {
    SseEmitter events = new SseEmitter();
    new Thread(
            () -> {
              try {
                Slow.work();
                events.send("one");
                Slow.work();
                events.send("two");
                events.complete();
              } catch (IOException thrown) {
                events.completeWithError(thrown);
              }
            })
        .start();
    return events;
  }

  @GetMapping("/download")
  ResponseEntity<StreamingResponseBody> download() {
    return ResponseEntity.ok(out -> {
      Slow.work();
      out.write("a,b\n".getBytes());
    });
  }

  @GetMapping("/half")
  void half(HttpServletResponse response) throws IOException {
    response.getOutputStream().write("The first ha".getBytes());
    response.flushBuffer();
    throw new IllegalStateException("The disk is gone");
  }

  @GetMapping({"/view", "/own-span/view"})
  ModelAndView view() {
    View invoice =
        (model, request, response) -> {
          Slow.work();
          response.getWriter().write("<h1>" + model.get("title") + " ฿</h1>");
        };
    return new ModelAndView(invoice, Map.of("title", "Invoice"));
  }

  @GetMapping("/forward")
  void forward(HttpServletRequest request, HttpServletResponse response) throws Exception {
    request.getRequestDispatcher("/status/forwarded").forward(request, response);
  }
}
