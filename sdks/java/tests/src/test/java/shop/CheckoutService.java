package shop;

import java.util.concurrent.CountDownLatch;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
class CheckoutService {

  private static final Logger LOG = LoggerFactory.getLogger(CheckoutService.class);

  private final PurchaseRepository purchases;
  private final PriceList prices;
  private final Receipts receipts;

  CheckoutService(PurchaseRepository purchases, PriceList prices, Receipts receipts) {
    this.purchases = purchases;
    this.prices = prices;
    this.receipts = receipts;
  }

  @Transactional
  Purchase place(String email, int amount) throws InterruptedException {
    if (amount > 100) {
      throw new IllegalStateException("The warehouse is empty");
    }
    LOG.info("Placing an order of {} for {}", prices.priceOf(amount), email);
    Purchase purchase = purchases.save(new Purchase(email, amount));
    CountDownLatch begun = new CountDownLatch(1);
    receipts.send(email, begun);
    // The transaction ends after this, so the steps always come in the same order. A busy machine
    // can take long to start a thread.
    begun.await();
    return purchase;
  }

  Purchase find(String email) {
    return purchases
        .findByEmail(email)
        .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "No such purchase"));
  }
}
