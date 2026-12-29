package attic;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;

/** Threads of the app, which it knows better than most apps do. */
@Configuration
class Movers {

  interface Crew extends ExecutorService {}

  static class SmallCrew extends ThreadPoolExecutor implements Crew {
    SmallCrew() {
      super(1, 1, 0, TimeUnit.SECONDS, new LinkedBlockingQueue<>());
    }
  }

  /** The name of the last task, for whoever wants to know what the threads did. */
  static class Diary {
    volatile String last = "";
  }

  record Lift(String what) implements Runnable {
    @Override
    public void run() {}
  }

  @Bean
  Diary diary() {
    return new Diary();
  }

  @Bean
  Crew crew() {
    return new SmallCrew();
  }

  @Bean
  ExecutorService packers() {
    return Executors.newFixedThreadPool(1);
  }

  @Bean
  ThreadPoolTaskExecutor lifters(Diary diary) {
    ThreadPoolTaskExecutor lifters = new ThreadPoolTaskExecutor();
    lifters.setCorePoolSize(1);
    lifters.setTaskDecorator(task -> {
      diary.last = ((Lift) task).what();
      return task;
    });
    return lifters;
  }
}
