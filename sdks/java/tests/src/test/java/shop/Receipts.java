package shop;

import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Async;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
class Receipts {

  private static final Logger LOG = LoggerFactory.getLogger(Receipts.class);

  private final JdbcClient database;
  private final ExecutorService printers;

  Receipts(JdbcClient database, ExecutorService printers) {
    this.database = database;
    this.printers = printers;
  }

  /**
   * @param begun tells the caller that a thread has started with it
   */
  @Async
  CompletableFuture<Integer> send(String email, CountDownLatch begun) {
    begun.countDown();
    Slow.work();
    return CompletableFuture.supplyAsync(() -> print(email), printers);
  }

  private int print(String email) {
    LOG.info("Printing a receipt for {}", email);
    return database.sql("select count(*) from purchase").query(Integer.class).single();
  }

  @Scheduled(
      initialDelayString = "${shop.receipts.first:1h}",
      fixedDelayString = "${shop.receipts.every:1h}")
  void cleanUp() {
    LOG.info("Cleaning up receipts");
    database.sql("delete from purchase where amount < 0").update();
  }

  @Scheduled(
      initialDelayString = "${shop.receipts.first:1h}",
      fixedDelayString = "${shop.receipts.every:1h}")
  void archive() {
    throw new IllegalStateException("The archive is full");
  }
}
