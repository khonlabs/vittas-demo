package radio;

import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.io.OutputStream;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.EnableWebSocketMessageBroker;
import org.springframework.web.socket.config.annotation.StompEndpointRegistry;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;
import org.springframework.web.socket.config.annotation.WebSocketMessageBrokerConfigurer;
import org.springframework.web.socket.handler.TextWebSocketHandler;

/** A station that goes on until someone turns it off, in every way that Spring has for that. */
@SpringBootApplication
public class RadioApp {

  /** How long it takes until the first part of an answer, and then until its end. */
  public static final int PART_MS = 300;

  public static final String LATER_WORK = "looked up the second song";

  @Bean
  ExecutorService studio() {
    return Executors.newCachedThreadPool();
  }

  @RestController
  record Station(ExecutorService studio) {

    private static final Logger LOG = LoggerFactory.getLogger(Station.class);

    @GetMapping("/emitter")
    SseEmitter events() {
      return play(new SseEmitter());
    }

    @PostMapping("/emitter")
    SseEmitter tools() {
      return play(new SseEmitter());
    }

    private SseEmitter play(SseEmitter songs) {
      studio.execute(() -> {
        try {
          pause();
          songs.send("1");
          pause();
          LOG.info(LATER_WORK);
          songs.send("2");
          songs.complete();
        } catch (IOException left) {
          songs.completeWithError(left);
        }
      });
      return songs;
    }

    @RequestMapping("/body")
    ResponseEntity<StreamingResponseBody> words() {
      return ResponseEntity.ok()
          .contentType(MediaType.APPLICATION_NDJSON)
          .body(Station::writeParts);
    }

    @GetMapping("/export")
    ResponseEntity<StreamingResponseBody> export() {
      return ResponseEntity.ok()
          .contentType(MediaType.parseMediaType("text/csv"))
          .body(Station::writeParts);
    }

    @RequestMapping("/servlet")
    void raw(HttpServletResponse response) throws IOException {
      response.setContentType("text/event-stream;charset=UTF-8");
      response.flushBuffer();
      pause();
      response.getWriter().write("data: 1\n\n");
      response.getWriter().flush();
      pause();
      response.getWriter().write("data: 2\n\n");
    }

    @RequestMapping("/full")
    void largerThanTheBuffer(HttpServletResponse response) throws IOException {
      response.setContentType("text/event-stream");
      response.getOutputStream().write(new byte[response.getBufferSize() + 1]);
      pause();
      pause();
      response.getOutputStream().write(1);
    }

    @GetMapping("/order")
    Map<String, Integer> order() {
      return Map.of("id", 1);
    }

    private static void writeParts(OutputStream body) throws IOException {
      pause();
      body.write("{}\n".getBytes());
      body.flush();
      pause();
      body.write("{}\n".getBytes());
    }

    private static void pause() {
      try {
        Thread.sleep(PART_MS);
      } catch (InterruptedException impossible) {
        throw new IllegalStateException(impossible);
      }
    }
  }

  @Configuration
  @EnableWebSocket
  @EnableWebSocketMessageBroker
  static class Talks implements WebSocketConfigurer, WebSocketMessageBrokerConfigurer {

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
      registry.addHandler(new TextWebSocketHandler(), "/talk");
    }

    @Override
    public void registerStompEndpoints(StompEndpointRegistry registry) {
      registry.addEndpoint("/stomp");
    }
  }
}
