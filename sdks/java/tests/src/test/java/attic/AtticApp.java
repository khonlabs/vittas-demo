package attic;

import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.scheduling.annotation.EnableAsync;
import org.springframework.scheduling.annotation.EnableScheduling;

/** Everything that works with Spring, though few people would write it like this. */
@SpringBootApplication
@EnableAsync
@EnableScheduling
public class AtticApp {

  public static final String[] SETTINGS = {
    "spring.main.allow-circular-references=true", "spring.sql.init.mode=never"
  };
}
