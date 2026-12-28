package io.github.khonlabs.vittas.internal.service;

import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.Step;
import io.github.khonlabs.vittas.internal.spring.Fields;
import io.github.khonlabs.vittas.internal.spring.Proxies;
import io.opentelemetry.context.Context;
import io.opentelemetry.context.Scope;
import java.lang.reflect.Method;
import java.util.Collection;
import java.util.List;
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
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.beans.factory.config.ConfigurableListableBeanFactory;
import org.springframework.beans.factory.support.RootBeanDefinition;
import org.springframework.core.task.SimpleAsyncTaskExecutor;
import org.springframework.core.task.TaskDecorator;
import org.springframework.scheduling.annotation.AsyncAnnotationAdvisor;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;

/**
 * Lets work on another thread belong to the request or job that started it, such as a method with
 * {@code @Async}. Java itself forgets who asked for it.
 */
record ThreadSteps(ConfigurableListableBeanFactory beans) implements BeanPostProcessor {

  private static final String CONTEXT = ThreadSteps.class.getName();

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
      Runnable continuing =
          Step.isInside() && mayWrap.getAsBoolean() ? Step.contextNow().wrap(task) : task;
      return present == null ? continuing : present.decorate(continuing);
    };
  }

  @Override
  public Object postProcessAfterInitialization(Object bean, String name) {
    if (bean instanceof Advised proxy) {
      Safely.run(() -> followAsync(proxy));
    }
    // Only one that the app knows by its interface can be replaced
    return bean instanceof ExecutorService executor
            && !comparesTasks(executor)
            && Safely.get(() -> isKnownByInterface(name), false)
        ? trace(executor)
        : bean;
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
      shared.setUserAttribute(CONTEXT, Step.contextNow());
    }
    return call.proceed();
  }

  private static Object onOtherThread(MethodInvocation call) throws Throwable {
    boolean isLeft =
        call instanceof ProxyMethodInvocation shared
            && shared.getUserAttribute(CONTEXT) instanceof Context;
    if (!isLeft) {
      return call.proceed();
    }
    Context context = (Context) ((ProxyMethodInvocation) call).getUserAttribute(CONTEXT);
    try (Scope ignored = context.makeCurrent()) {
      return call.proceed();
    }
  }

  private boolean isKnownByInterface(String name) {
    if (!beans.containsBeanDefinition(name)
        || !(beans.getMergedBeanDefinition(name) instanceof RootBeanDefinition definition)) {
      return false;
    }
    Method maker = definition.getResolvedFactoryMethod();
    return maker != null && maker.getReturnType().isInterface();
  }

  private static Object trace(ExecutorService executor) {
    return Proxies.standIn(
        executor,
        (standIn, called, arguments) -> {
          boolean isWork =
              switch (called.getName()) {
                case "execute", "submit", "invokeAll", "invokeAny" -> Step.isInside();
                default -> false;
              };
          if (isWork) {
            arguments[0] = continuing(Step.contextNow(), arguments[0]);
          }
          return called.getName().equals("equals")
              ? standIn == arguments[0]
              : Proxies.call(executor, called, arguments);
        });
  }

  private static Object continuing(Context context, Object work) {
    if (work instanceof Collection<?> all) {
      List<Object> each = all.stream().<Object>map(one -> continuing(context, one)).toList();
      return each;
    }
    if (work instanceof Callable<?> callable) {
      return context.wrap(callable);
    }
    return work instanceof Runnable runnable ? context.wrap(runnable) : work;
  }
}
