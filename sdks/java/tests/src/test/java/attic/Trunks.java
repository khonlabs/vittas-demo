package attic;

import attic.shelf.Shelf;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

/** Services that others use in ways that a class in their place would not notice. */
final class Trunks {

  private Trunks() {}

  @Retention(RetentionPolicy.RUNTIME)
  @interface Holds {
    String value();
  }

  @Service
  static class Clock {

    private final CountDownLatch ticked = new CountDownLatch(1);

    @Scheduled(fixedRate = 50)
    private void tick() {
      ticked.countDown();
    }

    public boolean hasTicked() throws InterruptedException {
      return ticked.await(5, TimeUnit.SECONDS);
    }
  }

  @Service
  static class Bell {

    private final StringBuilder heard = new StringBuilder();
    private final ApplicationEventPublisher events;

    Bell(ApplicationEventPublisher events) {
      this.events = events;
    }

    @EventListener
    private void hear(String sound) {
      heard.append(sound);
    }

    public String ring() {
      heard.setLength(0);
      events.publishEvent("ding");
      return heard.toString();
    }
  }

  @Service
  static class Lamp {

    @Value("${attic.lamp:bright}")
    String light;

    @Autowired Lamp self;

    boolean isItself() {
      return self.light.equals(light);
    }
  }

  @Service
  static class Box extends Shelf {

    private final String secret = "a letter".strip();

    Box() {
      super("old letters");
    }

    private String open() {
      return secret;
    }
  }

  @Service
  @Holds("coats")
  static class Wardrobe {

    private final int size = Integer.parseInt("3");

    public int size() {
      return size;
    }

    @Override
    public boolean equals(Object other) {
      return other instanceof Wardrobe wardrobe && wardrobe.size == size;
    }

    @Override
    public int hashCode() {
      return size;
    }
  }

  /** Reaches into the private parts of its neighbor, as Java lets it. */
  static String open(Box box) {
    return box.open();
  }
}
