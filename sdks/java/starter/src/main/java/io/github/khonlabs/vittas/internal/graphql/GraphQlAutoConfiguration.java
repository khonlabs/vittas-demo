package io.github.khonlabs.vittas.internal.graphql;

import graphql.GraphQL;
import io.github.khonlabs.vittas.internal.spring.WhenMeasured;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnClass;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Conditional;
import org.springframework.context.annotation.Fallback;
import org.springframework.graphql.execution.GraphQlSource;

/** Measures an API with Spring for GraphQL. */
@AutoConfiguration
@Conditional(WhenMeasured.class)
@ConditionalOnClass({GraphQL.class, GraphQlSource.class})
class GraphQlAutoConfiguration {

  /**
   * Spring Boot looks for beans of this type, and adds them to the API. An app that injects its own
   * still gets that one.
   */
  @Bean
  @Fallback
  static ResolverSteps vittasResolvers() {
    return new ResolverSteps();
  }
}
