package shop;

import io.opentelemetry.api.GlobalOpenTelemetry;
import io.opentelemetry.api.trace.Span;
import io.opentelemetry.context.Scope;
import jakarta.servlet.Filter;
import java.util.List;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.method.support.HandlerMethodArgumentResolver;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;
import org.springframework.web.servlet.function.RouterFunction;
import org.springframework.web.servlet.function.RouterFunctions;
import org.springframework.web.servlet.function.ServerResponse;

@Configuration(proxyBeanMethods = false)
class WebConfig implements WebMvcConfigurer {

  @Override
  public void addInterceptors(InterceptorRegistry registry) {
    registry.addInterceptor(new AuditInterceptor()).addPathPatterns("/orders/**");
  }

  @Override
  public void addArgumentResolvers(List<HandlerMethodArgumentResolver> resolvers) {
    resolvers.add(new CurrentUserResolver());
  }

  @Bean
  FilterRegistrationBean<Filter> versionHeader() {
    return new FilterRegistrationBean<>((request, response, chain) -> {
      Slow.work();
      chain.doFilter(request, response);
    });
  }

  /** Puts a span of the app itself around everything behind it. */
  @Bean
  FilterRegistrationBean<Filter> ownSpan() {
    FilterRegistrationBean<Filter> registration =
        new FilterRegistrationBean<>((request, response, chain) -> {
          Span span = GlobalOpenTelemetry.getTracer("shop").spanBuilder("own span").startSpan();
          try (Scope ignored = span.makeCurrent()) {
            chain.doFilter(request, response);
          } finally {
            span.end();
          }
        });
    registration.addUrlPatterns("/own-span/*");
    return registration;
  }

  @Bean
  RouterFunction<ServerResponse> status() {
    return RouterFunctions.route()
        .GET("/status/{part}", request -> ServerResponse.ok().body(request.pathVariable("part")))
        .build();
  }
}
