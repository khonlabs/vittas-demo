package attic;

import jakarta.servlet.Filter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.ServletResponse;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Scope;
import org.springframework.core.MethodParameter;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.method.support.AsyncHandlerMethodReturnValueHandler;
import org.springframework.web.method.support.HandlerMethodReturnValueHandler;
import org.springframework.web.method.support.ModelAndViewContainer;
import org.springframework.web.servlet.HandlerExceptionResolver;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.ModelAndView;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerAdapter;
import org.springframework.web.servlet.mvc.method.annotation.RequestResponseBodyMethodProcessor;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.ServletWebSocketHandlerRegistry;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;
import org.springframework.web.socket.handler.TextWebSocketHandler;

/** Parts of Spring that the app replaced with its own, or looks at from the inside. */
@Configuration
@EnableWebSocket
class Doors implements WebMvcConfigurer, WebSocketConfigurer {

  /** What the interceptor saw. */
  static final List<String> SEEN = new CopyOnWriteArrayList<>();

  /** An answer that only the app knows how to write. */
  record Later(String text) {}

  static final class Creak extends RuntimeException {}

  static final class Slam extends RuntimeException {}

  @Override
  public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
    registry.addHandler(new TextWebSocketHandler(), "/keyhole");
    ((ServletWebSocketHandlerRegistry) registry).setOrder(-1);
  }

  @Override
  public void addReturnValueHandlers(List<HandlerMethodReturnValueHandler> handlers) {
    handlers.add(new LaterHandler());
  }

  @Override
  public void addInterceptors(InterceptorRegistry registry) {
    registry
        .addInterceptor(
            new HandlerInterceptor() {
              @Override
              public boolean preHandle(
                  HttpServletRequest request, HttpServletResponse response, Object handler) {
                SEEN.add("before " + request.getRequestURI());
                return true;
              }

              @Override
              public void afterCompletion(
                  HttpServletRequest request,
                  HttpServletResponse response,
                  Object handler,
                  Exception thrown) {
                SEEN.add("after " + request.getRequestURI());
              }
            })
        .addPathPatterns("/stairs/**");
  }

  static class LaterHandler implements AsyncHandlerMethodReturnValueHandler {

    @Override
    public boolean supportsReturnType(MethodParameter type) {
      return type.getParameterType() == Later.class;
    }

    @Override
    public boolean isAsyncReturnValue(Object value, MethodParameter type) {
      return value instanceof Later;
    }

    @Override
    public void handleReturnValue(
        Object value,
        MethodParameter type,
        ModelAndViewContainer container,
        NativeWebRequest request)
        throws IOException {
      container.setRequestHandled(true);
      request
          .getNativeResponse(HttpServletResponse.class)
          .getWriter()
          .write("later: " + ((Later) value).text());
    }
  }

  @RestControllerAdvice
  static class Hinges {
    @ExceptionHandler
    Later creak(Creak creak) {
      return new Later("it creaks");
    }
  }

  /** Answers before anything of Spring gets to see the exception. */
  @Component
  @Order(Ordered.HIGHEST_PRECEDENCE)
  static class Butler implements HandlerExceptionResolver {
    @Override
    public ModelAndView resolveException(
        HttpServletRequest request,
        HttpServletResponse response,
        Object handler,
        Exception thrown) {
      if (!(thrown instanceof Slam)) {
        return null;
      }
      response.setStatus(503);
      return new ModelAndView();
    }
  }

  /** Is made anew for everyone who asks for it. */
  static class Draft implements Filter {

    @Override
    public void doFilter(ServletRequest request, ServletResponse response, FilterChain chain)
        throws IOException, ServletException {
      chain.doFilter(request, response);
    }
  }

  @Bean
  @Scope("prototype")
  Draft draft(AtomicInteger drafts) {
    drafts.incrementAndGet();
    return new Draft();
  }

  /** How many of them the app has made. */
  @Bean
  AtomicInteger drafts() {
    return new AtomicInteger();
  }

  /** Counts a part of Spring by its class, as apps do that want to change it. */
  @Component
  static class Inspector {

    @Autowired private RequestMappingHandlerAdapter adapter;

    long bodies() {
      return adapter.getReturnValueHandlers().stream()
          .filter(RequestResponseBodyMethodProcessor.class::isInstance)
          .count();
    }
  }
}
