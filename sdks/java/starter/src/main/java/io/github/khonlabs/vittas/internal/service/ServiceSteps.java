package io.github.khonlabs.vittas.internal.service;

import io.github.khonlabs.vittas.internal.core.Job;
import io.github.khonlabs.vittas.internal.core.Layer;
import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.Step;
import io.github.khonlabs.vittas.internal.core.StepOptions;
import io.github.khonlabs.vittas.internal.spring.Classes;
import java.lang.reflect.Method;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.aopalliance.intercept.MethodInterceptor;
import org.aopalliance.intercept.MethodInvocation;
import org.springframework.aop.support.AopUtils;
import org.springframework.aop.support.StaticMethodMatcherPointcutAdvisor;
import org.springframework.core.MethodClassKey;

/**
 * Measures the methods of the app's own beans, such as those with {@code @Service}. Spring calls it
 * in the same way as the code behind {@code @Transactional}.
 */
final class ServiceSteps extends StaticMethodMatcherPointcutAdvisor {

  private static final long serialVersionUID = 1;

  private final transient Map<MethodClassKey, Work> known = new ConcurrentHashMap<>();
  private final transient AppBeans app;

  /** What a method is, both when a request calls it and when Spring does. */
  private record Work(StepOptions step, StepOptions job) {}

  ServiceSteps(AppBeans app) {
    this.app = app;
    setClassFilter(app::isMeasured);
    setAdvice((MethodInterceptor) this::measure);
    // Around transactions, so that saving them belongs to the method
    setOrder(HIGHEST_PRECEDENCE);
  }

  @Override
  public boolean matches(Method method, Class<?> type) {
    return app.isMeasured(method, type);
  }

  private Object measure(MethodInvocation call) throws Throwable {
    Class<?> type = AopUtils.getTargetClass(call.getThis());
    MethodClassKey key = new MethodClassKey(call.getMethod(), type);
    Work work =
        Safely.get(
            () -> known.computeIfAbsent(key, unknown -> describe(call.getMethod(), type)), null);
    if (work == null) {
      return call.proceed();
    }
    if (work.job() == null || Step.isInside()) {
      return Step.measure(work.step(), call::proceed);
    }
    // A job that is not named after the method shows which one it was with a step
    return work.job().name().equals(work.step().name())
        ? Job.run(work.job(), call::proceed)
        : Job.run(work.job(), () -> Step.measure(work.step(), call::proceed));
  }

  private static Work describe(Method method, Class<?> type) {
    String name = Classes.nameOf(type, method);
    Trigger trigger = Trigger.of(method, type);
    StepOptions step =
        trigger != null && trigger.isMessage()
            ? StepOptions.of(name, Layer.HANDLER, trigger.annotation())
            : StepOptions.of(name, Layer.PROVIDER, "@Service bean").lazy();
    StepOptions job =
        trigger == null
            ? null
            : StepOptions.of(trigger.jobName(name, method, type), Layer.JOB, trigger.annotation());
    return new Work(Classes.inPackage(step, type), job);
  }
}
