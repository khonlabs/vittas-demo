package bank;

import io.micrometer.observation.Observation;
import io.micrometer.observation.ObservationHandler;
import io.micrometer.observation.ObservationRegistry;
import java.util.Set;
import java.util.concurrent.ConcurrentSkipListSet;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.http.HttpStatus;
import org.springframework.security.config.annotation.method.configuration.EnableMethodSecurity;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.HttpStatusEntryPoint;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.stereotype.Component;

/** An app where every account belongs to someone. */
@SpringBootApplication
@EnableMethodSecurity
public class BankApp {

  /** What an app has when it uses Actuator. Spring Security then counts its own checks. */
  @Bean
  ObservationRegistry observations(Counted counted) {
    ObservationRegistry observations = ObservationRegistry.create();
    observations.observationConfig().observationHandler(counted);
    return observations;
  }

  /** The names of everything that Spring counted. */
  @Component
  public static class Counted implements ObservationHandler<Observation.Context> {

    private final Set<String> names = new ConcurrentSkipListSet<>();

    @Override
    public void onStop(Observation.Context context) {
      names.add(context.getName() + " " + context.getContextualName());
    }

    @Override
    public boolean supportsContext(Observation.Context context) {
      return true;
    }

    public Set<String> names() {
      return Set.copyOf(names);
    }

    public void clear() {
      names.clear();
    }

    /** Waits until something with this name has ended. */
    public void await(String name) {
      long deadline = System.nanoTime() + 5_000_000_000L;
      while (!names.contains(name)) {
        if (System.nanoTime() > deadline) {
          throw new IllegalStateException("Spring never counted " + name + ", only " + names);
        }
        Thread.onSpinWait();
      }
    }
  }

  @Bean
  SecurityFilterChain security(HttpSecurity http) throws Exception {
    return http.csrf(AbstractHttpConfigurer::disable)
        .addFilterBefore(new TokenFilter(), UsernamePasswordAuthenticationFilter.class)
        .authorizeHttpRequests(rules ->
            rules.requestMatchers("/rates", "/error").permitAll().anyRequest().authenticated())
        .exceptionHandling(errors ->
            errors.authenticationEntryPoint(new HttpStatusEntryPoint(HttpStatus.UNAUTHORIZED)))
        .build();
  }
}
