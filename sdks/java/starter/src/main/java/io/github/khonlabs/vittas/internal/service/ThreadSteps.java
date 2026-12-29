package io.github.khonlabs.vittas.internal.service;

import io.github.khonlabs.vittas.internal.core.Moment;
import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.Step;
import io.github.khonlabs.vittas.internal.spring.BeanReplacer;
import io.github.khonlabs.vittas.internal.spring.Fields;
import io.github.khonlabs.vittas.internal.spring.Proxies;
import io.opentelemetry.context.Scope;
import java.util.Collection;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.PriorityBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.function.BooleanSupplier;
import org.aopalliance.intercept.MethodInterceptor;
import org.aopalliance.intercept.MethodInvocation;
import org.springframework.aop.Advisor;
import org.springframework.aop.ProxyMethodInvocation;
import org.springframework.aop.framework.Advised;
import org.springframework.beans.factory.config.ConfigurableListableBeanFactory;
import org.springframework.core.task.SimpleAsyncTaskExecutor;
import org.springframework.core.task.TaskDecorator;
import org.springframework.scheduling.annotation.AsyncAnnotationAdvisor;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;

/**
 * Lets work on another thread belong to the request or job that started it, such as a method with
 * {@code @Async}. Java itself forgets who asked for it.
 */
final class ThreadSteps extends BeanReplacer<ExecutorService> {

  private static final String MOMENT = ThreadSteps.class.getName();

  ThreadSteps(ConfigurableListableBeanFactory beans) {
    super(ExecutorService.class, beans);
  }

  /** Before the executor starts, because it does not look at its decorator again after that. */
  @Override
  public Object postProcessBeforeInitialization(Object bean, String name) {
    Safely.run(() -> {
      if (bean instanceof ThreadPoolTaskExecutor executor) {
        executor.setTaskDecorator(
            around(presentIn(bean), () -> !comparesTasks(executor.getThreadPoolExecutor())));
      } else if (bean instanceof SimpleAsyncTaskExecutor executor) {
        executor.setTaskDecorator(around(presentIn(bean), () -> true));
      }
    });
    return bean;
  }

  private static TaskDecorator presentIn(Object executor) {
    return Fields.read(executor, "taskDecorator", TaskDecorator.class);
  }

  /** A queue that takes the most important task first cannot compare what is around the tasks. */
  private static boolean comparesTasks(ExecutorService executor) {
    return executor instanceof ThreadPoolExecutor pool
        && pool.getQueue() instanceof PriorityBlockingQueue;
  }

  private static TaskDecorator around(TaskDecorator present, BooleanSupplier mayWrap) {
    return task -> {
      // The app can cast what its own decorator gets, so that one goes first
      Runnable decorated = present == null ? task : present.decorate(task);
      return Safely.get(
          () -> mayWrap.getAsBoolean() ? Moment.now().wrap(decorated) : decorated, decorated);
    };
  }

  @Override
  public Object postProcessAfterInitialization(Object bean, String name) {
    if (bean instanceof Advised proxy) {
      Safely.run(() -> followAsync(proxy));
    }
    return super.postProcessAfterInitialization(bean, name);
  }

  /**
   * Spring picks the executor for {@code @Async} in many ways, and some are no beans. So the call
   * itself carries what it belongs to.
   */
  private static void followAsync(Advised proxy) {
    Advisor[] advisors = proxy.getAdvisors();
    for (int index = 0; index < advisors.length; index++) {
      if (advisors[index] instanceof AsyncAnnotationAdvisor) {
        proxy.addAdvice(index + 1, (MethodInterceptor) ThreadSteps::onOtherThread);
        proxy.addAdvice(index, (MethodInterceptor) ThreadSteps::onThreadOfCaller);
        return;
      }
    }
  }

  private static Object onThreadOfCaller(MethodInvocation call) throws Throwable {
    if (Step.isInside() && call instanceof ProxyMethodInvocation shared) {
      shared.setUserAttribute(MOMENT, Moment.now());
    }
    return call.proceed();
  }

  private static Object onOtherThread(MethodInvocation call) throws Throwable {
    if (call instanceof ProxyMethodInvocation shared
        && shared.getUserAttribute(MOMENT) instanceof Moment moment) {
      try (Scope ignored = moment.resume()) {
        return call.proceed();
      }
    }
    return call.proceed();
  }

  @Override
  protected Object replace(ExecutorService executor, String name) {
    if (comparesTasks(executor)) {
      return executor;
    }
    return executor.getClass() == ThreadPoolExecutor.class
        ? new TracedPool((ThreadPoolExecutor) executor)
        : Proxies.around(executor, ThreadSteps::handOver);
  }

  private static Object handOver(MethodInvocation call) throws Throwable {
    switch (call.getMethod().getName()) {
      case "execute", "submit", "invokeAll", "invokeAny" ->
          Safely.run(() -> {
            Object[] arguments = call.getArguments();
            arguments[0] = continuing(arguments[0]);
          });
      default -> {}
    }
    return call.proceed();
  }

  private static Object continuing(Object work) {
    Moment moment = Moment.now();
    if (work instanceof Collection<?> all) {
      return all.stream().map(ThreadSteps::continuing).toList();
    }
    if (work instanceof Callable<?> callable) {
      return moment.wrap(callable);
    }
    return work instanceof Runnable runnable ? moment.wrap(runnable) : work;
  }
}
