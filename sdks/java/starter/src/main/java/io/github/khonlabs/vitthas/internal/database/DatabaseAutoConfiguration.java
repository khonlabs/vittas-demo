package io.github.khonlabs.vitthas.internal.database;

import io.github.khonlabs.vitthas.internal.spring.WhenMeasured;
import io.lettuce.core.event.command.CommandListener;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnClass;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Conditional;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.repository.core.support.RepositoryFactoryBeanSupport;

/** Measures queries over JDBC, which JPA, JdbcClient, MyBatis and jOOQ use as well, and Redis. */
@AutoConfiguration
@Conditional(WhenMeasured.class)
class DatabaseAutoConfiguration {

  @Bean(autowireCandidate = false)
  static DataSourceSteps vitthasDataSources() {
    return new DataSourceSteps();
  }

  @Configuration(proxyBeanMethods = false)
  @ConditionalOnClass({LettuceConnectionFactory.class, CommandListener.class})
  static class Redis {

    @Bean(autowireCandidate = false)
    static RedisSteps vitthasRedis() {
      return new RedisSteps();
    }
  }

  @Configuration(proxyBeanMethods = false)
  @ConditionalOnClass(RepositoryFactoryBeanSupport.class)
  static class Repositories {

    @Bean(autowireCandidate = false)
    static RepositorySteps vitthasRepositories() {
      return new RepositorySteps();
    }
  }
}
