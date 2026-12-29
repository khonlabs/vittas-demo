package attic;

import attic.Movers.Crew;
import attic.Movers.Diary;
import attic.Movers.Lift;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ThreadPoolExecutor;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
class MoverController {

  private final Crew crew;
  private final ThreadPoolExecutor packers;
  private final ThreadPoolTaskExecutor lifters;
  private final Diary diary;

  MoverController(
      Crew crew,
      @Qualifier("packers") ExecutorService packers,
      @Qualifier("lifters") ThreadPoolTaskExecutor lifters,
      Diary diary) {
    this.crew = crew;
    this.packers = (ThreadPoolExecutor) packers;
    this.lifters = lifters;
    this.diary = diary;
  }

  @GetMapping("/crew")
  String crew() throws Exception {
    return crew.submit(() -> "moved").get();
  }

  @GetMapping("/lift")
  String lift() {
    lifters.execute(new Lift("a piano"));
    return diary.last;
  }

  /** Takes a task back that no thread has started yet. */
  @GetMapping("/unpack")
  String unpack() throws InterruptedException {
    CountDownLatch started = new CountDownLatch(1);
    CountDownLatch end = new CountDownLatch(1);
    packers.execute(() -> {
      started.countDown();
      try {
        end.await();
      } catch (InterruptedException stopped) {
        Thread.currentThread().interrupt();
      }
    });
    started.await();
    Runnable late = () -> {};
    packers.execute(late);
    String waiting =
        packers.getQueue().size() + " of " + packers.getMaximumPoolSize() + packers.remove(late);
    end.countDown();
    return waiting + packers.getQueue().size();
  }
}
