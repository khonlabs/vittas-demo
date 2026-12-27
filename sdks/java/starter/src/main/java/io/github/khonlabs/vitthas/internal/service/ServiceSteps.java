package io.github.khonlabs.vitthas.internal.service;

import io.github.khonlabs.vitthas.internal.core.Job;
import io.github.khonlabs.vitthas.internal.core.Layer;
import io.github.khonlabs.vitthas.internal.core.Step;
import io.github.khonlabs.vitthas.internal.core.StepOptions;
import io.github.khonlabs.vitthas.internal.spring.Classes;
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
    Work work = known.computeIfAbsent(key, unknown -> describe(call.getMethod(), type));
    boolean isAsked = work.job() == null || Step.isInside();
    return isAsked ? Step.measure(work.step(), call::proceed) : Job.run(work.job(), call::proceed);
  }

  private static Work describe(Method method, Class<?> type) {
    String name = Classes.nameOf(type, method);
    Trigger trigger = Trigger.of(method, type);
    StepOptions step =
        trigger != null && trigger.isMessage()
            ? StepOptions.of(name, Layer.HANDLER, trigger.annotation())
            : StepOptions.of(name, Layer.PROVIDER, "@Service bean").lazy();
    StepOptions job =
        trigger == null ? null : StepOptions.of(name, Layer.JOB, trigger.annotation());
    return new Work(Classes.inPackage(step, type), job);
  }
}
