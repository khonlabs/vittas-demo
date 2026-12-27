package io.github.khonlabs.vitthas.internal.database;

import io.github.khonlabs.vitthas.internal.core.Database;
import io.github.khonlabs.vitthas.internal.core.Safely;
import io.lettuce.core.AbstractRedisClient;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.context.SmartLifecycle;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;

/** Follows the commands that the app sends to Redis with Lettuce, which Spring Boot comes with. */
final class RedisSteps implements BeanPostProcessor, SmartLifecycle {

  /** A factory makes a new client whenever it starts again. */
  private record Followed(LettuceConnectionFactory factory, RedisCommands commands) {}

  private final List<Followed> factories = new CopyOnWriteArrayList<>();
  private boolean isRunning;

  @Override
  public Object postProcessAfterInitialization(Object bean, String name) {
    if (bean instanceof LettuceConnectionFactory factory) {
      Safely.run(() -> {
        Followed followed = new Followed(factory, new RedisCommands(describe(factory)));
        factories.add(followed);
        listen(followed);
      });
    }
    return bean;
  }

  private static Database describe(LettuceConnectionFactory factory) {
    boolean hasOneServer =
        factory.getClusterConfiguration() == null && factory.getSentinelConfiguration() == null;
    return new Database(
        "Lettuce",
        "redis",
        String.valueOf(factory.getDatabase()),
        hasOneServer ? factory.getHostName() : "",
        hasOneServer ? factory.getPort() : 0);
  }

  private static void listen(Followed followed) {
    // Most factories start with their bean, and the others when all beans exist
    if (followed.factory().isRunning()) {
      AbstractRedisClient client = followed.factory().getRequiredNativeClient();
      client.removeListener(followed.commands());
      client.addListener(followed.commands());
    }
  }

  @Override
  public void start() {
    factories.forEach(followed -> Safely.run(() -> listen(followed)));
    isRunning = true;
  }

  @Override
  public void stop() {
    isRunning = false;
  }

  @Override
  public boolean isRunning() {
    return isRunning;
  }

  /** After the factories, which use 0 unless the app says otherwise, and before the web server. */
  @Override
  public int getPhase() {
    return 1;
  }
}
