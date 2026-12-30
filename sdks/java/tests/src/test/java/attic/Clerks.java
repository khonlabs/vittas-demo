package attic;

import java.io.Serializable;
import java.lang.annotation.Annotation;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.reflect.ParameterizedType;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.springframework.context.annotation.Scope;
import org.springframework.context.annotation.ScopedProxyMode;
import org.springframework.stereotype.Service;

/** Services that would lose what they keep, or would not be found, behind a proxy. */
final class Clerks {

  private Clerks() {}

  /** Gives others objects that read and change what it keeps for itself. */
  @Service
  static class Counter {

    private int count = 1;
    protected final String unit = "stamps".strip();
    String place = "hall".strip();

    static String of(Counter counter) {
      return counter.count + counter.unit;
    }

    static class Reader {

      private final Counter counter;

      Reader(Counter counter) {
        this.counter = counter;
      }

      int raise() {
        return ++counter.count;
      }
    }

    public int count() {
      return count;
    }
  }

  interface Order {}

  record Buy(String what) implements Order {}

  record Sell(String what) implements Order {}

  interface Handler<T extends Order> {
    String handle(T order);
  }

  @Service
  static class Buyer implements Handler<Buy> {
    @Override
    public String handle(Buy order) {
      return "bought " + order.what();
    }
  }

  @Service
  static class Seller implements Handler<Sell> {
    @Override
    public String handle(Sell order) {
      return "sold " + order.what();
    }
  }

  /** Finds the one for an order by what its class says, as many command buses do. */
  @Service
  static class Orders {

    private final Map<Class<?>, Handler<Order>> handlers;

    @SuppressWarnings("unchecked")
    Orders(List<Handler<?>> all) {
      handlers =
          all.stream()
              .collect(
                  Collectors.toMap(
                      handler ->
                          Stream.of(handler.getClass().getGenericInterfaces())
                              .map(ParameterizedType.class::cast)
                              .map(type -> (Class<?>) type.getActualTypeArguments()[0])
                              .findFirst()
                              .orElseThrow(),
                      handler -> (Handler<Order>) handler));
    }

    public String handle(Order order) {
      return handlers.get(order.getClass()).handle(order);
    }
  }

  interface Payment {
    String pay();
  }

  @Service
  static class Card implements Payment {
    @Override
    public String pay() {
      return "by card";
    }
  }

  @Service
  static class Cash implements Payment {
    @Override
    public String pay() {
      return "in cash";
    }
  }

  @Service
  static class Payments {

    private final Map<Class<?>, Payment> all;

    Payments(List<Payment> all) {
      this.all = all.stream().collect(Collectors.toMap(Payment::getClass, Function.identity()));
    }

    public String pay(Class<? extends Payment> kind) {
      Payment payment = all.get(kind);
      return payment == null ? "not at all" : payment.pay();
    }
  }

  @Retention(RetentionPolicy.RUNTIME)
  @interface On {
    String value();
  }

  /** The app looks for the annotations on its methods. */
  @Service
  static class Press {

    @On("start")
    public String begin() {
      return "began";
    }

    static Map<String, String> marksOf(Object bean) {
      Map<String, String> marks = new TreeMap<>();
      Stream.of(bean.getClass().getDeclaredMethods())
          .forEach(method -> {
            for (Annotation mark : method.getAnnotations()) {
              if (mark instanceof On on) {
                marks.put(on.value(), method.getName());
              }
            }
          });
      return marks;
    }
  }

  /** Something that is written down as it is, such as one that a session keeps. */
  @Service
  @Scope("prototype")
  static class Draft implements Serializable {

    private static final long serialVersionUID = 1;

    private String title = "none";

    public String getTitle() {
      return title;
    }

    public void setTitle(String title) {
      this.title = title;
    }
  }

  @Service
  @Scope(value = "session", proxyMode = ScopedProxyMode.TARGET_CLASS)
  static class Basket {

    private int size;

    public int fill() {
      return ++size;
    }
  }

  /** One that a controller gives back, for Jackson to write down. */
  @Service
  static class Opening {

    private final int hour = Integer.parseInt("9");

    public int getHour() {
      return hour;
    }
  }

  /** Whoever wakes it up has to hold the same object. */
  @Service
  static class Queue {

    private String next;

    public synchronized String take() throws InterruptedException {
      long end = System.currentTimeMillis() + 5_000;
      while (next == null && System.currentTimeMillis() < end) {
        wait(5_000);
      }
      return next;
    }

    public synchronized void put(String one) {
      next = one;
    }
  }

  /** Hands out its own code. */
  @Service
  static class Teller {

    private final String name = "Tess".strip();

    public Supplier<String> greeting() {
      return () -> "I am " + name;
    }
  }
}
