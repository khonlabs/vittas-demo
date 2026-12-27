package io.github.khonlabs.vitthas.internal.database;

import com.zaxxer.hikari.HikariDataSource;
import com.zaxxer.hikari.HikariPoolMXBean;
import io.github.khonlabs.vitthas.internal.core.Library;
import io.github.khonlabs.vitthas.internal.core.Safely;
import io.github.khonlabs.vitthas.internal.metrics.Pools;
import io.github.khonlabs.vitthas.internal.spring.Proxies;
import java.sql.Connection;
import javax.sql.DataSource;
import org.aopalliance.intercept.MethodInterceptor;
import org.aopalliance.intercept.MethodInvocation;
import org.springframework.aop.scope.ScopedObject;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.util.ClassUtils;

/** Follows every connection that the app takes from a {@link DataSource}. */
final class DataSourceSteps implements BeanPostProcessor {

  private static final boolean HAS_HIKARI =
      ClassUtils.isPresent("com.zaxxer.hikari.HikariDataSource", null);

  @Override
  public Object postProcessAfterInitialization(Object bean, String name) {
    if (!(bean instanceof DataSource source) || bean instanceof ScopedObject) {
      return bean;
    }
    return Safely.get(
        () -> {
          if (HAS_HIKARI) {
            Hikari.watch(source, name);
          }
          return Proxies.around(source, new Traced(new Databases()));
        },
        bean);
  }

  private record Traced(Databases databases) implements MethodInterceptor {

    @Override
    public Object invoke(MethodInvocation call) throws Throwable {
      boolean isOpening =
          call.getMethod().getName().equals("getConnection")
              && call.getMethod().getReturnType() == Connection.class;
      if (!isOpening) {
        return call.proceed();
      }
      Connection connection = (Connection) Library.measure(databases::waiting, call::proceed);
      return Safely.get(() -> ConnectionSteps.trace(connection, databases), connection);
    }
  }

  /** In a class of its own, because not every app has this library. */
  private static final class Hikari {

    static void watch(DataSource source, String name) {
      if (source instanceof HikariDataSource hikari) {
        // It makes up a name when it starts, which says less than that of the bean
        String given = hikari.getPoolName();
        Pools.watch(given == null ? name : given, hikari, Hikari::read);
      }
    }

    private static Pools.Use read(HikariDataSource source) {
      HikariPoolMXBean pool = source.getHikariPoolMXBean();
      // It only starts with the first connection
      return pool == null
          ? new Pools.Use(0, 0)
          : new Pools.Use(pool.getActiveConnections(), pool.getThreadsAwaitingConnection());
    }
  }
}
