package press;

import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.PriorityBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/** Prints the most important page first, so its threads compare the tasks that wait for them. */
@SpringBootApplication
public class PressApp {

  private record Page(int importance, CountDownLatch left) implements Runnable, Comparable<Page> {

    @Override
    public void run() {
      left.countDown();
    }

    @Override
    public int compareTo(Page other) {
      return Integer.compare(other.importance, importance);
    }
  }

  @Bean
  ExecutorService printers() {
    return new ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS, new PriorityBlockingQueue<>());
  }

  @Bean
  ThreadPoolTaskExecutor springPrinters() {
    ThreadPoolTaskExecutor printers =
        new ThreadPoolTaskExecutor() {
          @Override
          protected BlockingQueue<Runnable> createQueue(int capacity) {
            return new PriorityBlockingQueue<>();
          }
        };
    printers.setCorePoolSize(1);
    return printers;
  }

  @RestController
  record PressController(ExecutorService printers, ThreadPoolTaskExecutor springPrinters) {

    @GetMapping("/print")
    String print() throws InterruptedException {
      printWith(printers);
      printWith(springPrinters);
      return "printed";
    }

    private static void printWith(Executor printers) throws InterruptedException {
      CountDownLatch left = new CountDownLatch(3);
      for (int importance = 0; importance < 3; importance++) {
        printers.execute(new Page(importance, left));
      }
      left.await();
    }
  }
}
