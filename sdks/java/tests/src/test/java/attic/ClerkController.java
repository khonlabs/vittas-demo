package attic;

import attic.Clerks.Basket;
import attic.Clerks.Buy;
import attic.Clerks.Card;
import attic.Clerks.Cash;
import attic.Clerks.Counter;
import attic.Clerks.Draft;
import attic.Clerks.Opening;
import attic.Clerks.Orders;
import attic.Clerks.Payments;
import attic.Clerks.Press;
import attic.Clerks.Queue;
import attic.Clerks.Sell;
import attic.Clerks.Teller;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.ObjectOutputStream;
import java.util.concurrent.CompletableFuture;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
class ClerkController {

  private final Counter counter;
  private final Orders orders;
  private final Payments payments;
  private final Press press;
  private final ObjectProvider<Draft> drafts;
  private final Basket basket;
  private final Opening opening;
  private final Queue queue;
  private final Teller teller;

  ClerkController(
      Counter counter,
      Orders orders,
      Payments payments,
      Press press,
      ObjectProvider<Draft> drafts,
      Basket basket,
      Opening opening,
      Queue queue,
      Teller teller) {
    this.counter = counter;
    this.orders = orders;
    this.payments = payments;
    this.press = press;
    this.drafts = drafts;
    this.basket = basket;
    this.opening = opening;
    this.queue = queue;
    this.teller = teller;
  }

  @GetMapping("/clerks/counter")
  String counter() {
    return Counter.of(counter)
        + new Counter.Reader(counter).raise()
        + counter.count()
        + counter.unit
        + counter.place;
  }

  @GetMapping("/clerks/orders")
  String orders() {
    return orders.handle(new Buy("tea")) + orders.handle(new Sell("milk"));
  }

  @GetMapping("/clerks/payments")
  String payments() {
    return payments.pay(Card.class) + payments.pay(Cash.class);
  }

  @GetMapping("/clerks/press")
  String press() {
    return Press.marksOf(press).toString() + press.begin();
  }

  @GetMapping("/clerks/draft")
  Draft draft() throws IOException {
    Draft draft = drafts.getObject();
    draft.setTitle("a letter");
    new ObjectOutputStream(new ByteArrayOutputStream()).writeObject(draft);
    return draft;
  }

  @GetMapping("/clerks/basket")
  String basket() {
    return basket.fill() + "" + basket.fill();
  }

  @GetMapping("/clerks/opening")
  Opening opening() {
    return opening;
  }

  @GetMapping("/clerks/queue")
  String queue() {
    CompletableFuture<Void> other =
        CompletableFuture.runAsync(() -> {
          queue.put("a customer");
          synchronized (queue) {
            queue.notifyAll();
          }
        });
    try {
      return queue.take();
    } catch (InterruptedException stopped) {
      return "nobody";
    } finally {
      other.join();
    }
  }

  @GetMapping("/clerks/teller")
  String teller() {
    return teller.greeting().get();
  }
}
