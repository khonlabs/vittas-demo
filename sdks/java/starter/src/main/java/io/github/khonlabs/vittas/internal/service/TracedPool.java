package io.github.khonlabs.vittas.internal.service;

import io.github.khonlabs.vittas.internal.core.Moment;
import io.github.khonlabs.vittas.internal.core.Moment.Continued;
import java.util.Collection;
import java.util.List;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Future;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.RejectedExecutionHandler;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/**
 * Stands in for a pool of the app, and gives its tasks along with what they belong to. Many apps
 * ask their pool how busy it is, so it has to be one too. Java allows no proxy of its own classes,
 * so every method is here. The pool that this one is itself never has a thread.
 */
final class TracedPool extends ThreadPoolExecutor {

  private final ThreadPoolExecutor pool;

  TracedPool(ThreadPoolExecutor pool) {
    super(0, 1, 0, TimeUnit.SECONDS, new LinkedBlockingQueue<>());
    this.pool = pool;
  }

  @Override
  public void execute(Runnable task) {
    pool.execute(Moment.now().wrap(task));
  }

  @Override
  public Future<?> submit(Runnable task) {
    return pool.submit(Moment.now().wrap(task));
  }

  @Override
  public <T> Future<T> submit(Runnable task, T result) {
    return pool.submit(Moment.now().wrap(task), result);
  }

  @Override
  public <T> Future<T> submit(Callable<T> task) {
    return pool.submit(Moment.now().wrap(task));
  }

  @Override
  public <T> List<Future<T>> invokeAll(Collection<? extends Callable<T>> tasks)
      throws InterruptedException {
    return pool.invokeAll(Moment.now().wrapAll(tasks));
  }

  @Override
  public <T> List<Future<T>> invokeAll(
      Collection<? extends Callable<T>> tasks, long time, TimeUnit unit)
      throws InterruptedException {
    return pool.invokeAll(Moment.now().wrapAll(tasks), time, unit);
  }

  @Override
  public <T> T invokeAny(Collection<? extends Callable<T>> tasks)
      throws InterruptedException, ExecutionException {
    return pool.invokeAny(Moment.now().wrapAll(tasks));
  }

  @Override
  public <T> T invokeAny(Collection<? extends Callable<T>> tasks, long time, TimeUnit unit)
      throws InterruptedException, ExecutionException, TimeoutException {
    return pool.invokeAny(Moment.now().wrapAll(tasks), time, unit);
  }

  @Override
  public void shutdown() {
    pool.shutdown();
  }

  @Override
  public List<Runnable> shutdownNow() {
    return pool.shutdownNow().stream().map(TracedPool::taskOf).toList();
  }

  @Override
  public boolean isShutdown() {
    return pool.isShutdown();
  }

  @Override
  public boolean isTerminating() {
    return pool.isTerminating();
  }

  @Override
  public boolean isTerminated() {
    return pool.isTerminated();
  }

  @Override
  public boolean awaitTermination(long time, TimeUnit unit) throws InterruptedException {
    return pool.awaitTermination(time, unit);
  }

  @Override
  public void setThreadFactory(ThreadFactory factory) {
    pool.setThreadFactory(factory);
  }

  @Override
  public ThreadFactory getThreadFactory() {
    return pool.getThreadFactory();
  }

  @Override
  public void setRejectedExecutionHandler(RejectedExecutionHandler handler) {
    pool.setRejectedExecutionHandler(handler);
  }

  @Override
  public RejectedExecutionHandler getRejectedExecutionHandler() {
    return pool.getRejectedExecutionHandler();
  }

  @Override
  public void setCorePoolSize(int size) {
    pool.setCorePoolSize(size);
  }

  @Override
  public int getCorePoolSize() {
    return pool.getCorePoolSize();
  }

  @Override
  public boolean prestartCoreThread() {
    return pool.prestartCoreThread();
  }

  @Override
  public int prestartAllCoreThreads() {
    return pool.prestartAllCoreThreads();
  }

  @Override
  public boolean allowsCoreThreadTimeOut() {
    return pool.allowsCoreThreadTimeOut();
  }

  @Override
  public void allowCoreThreadTimeOut(boolean allows) {
    pool.allowCoreThreadTimeOut(allows);
  }

  @Override
  public void setMaximumPoolSize(int size) {
    pool.setMaximumPoolSize(size);
  }

  @Override
  public int getMaximumPoolSize() {
    return pool.getMaximumPoolSize();
  }

  @Override
  public void setKeepAliveTime(long time, TimeUnit unit) {
    pool.setKeepAliveTime(time, unit);
  }

  @Override
  public long getKeepAliveTime(TimeUnit unit) {
    return pool.getKeepAliveTime(unit);
  }

  @Override
  public BlockingQueue<Runnable> getQueue() {
    return pool.getQueue();
  }

  @Override
  public boolean remove(Runnable task) {
    for (Runnable waiting : pool.getQueue()) {
      if (task.equals(taskOf(waiting))) {
        return pool.remove(waiting);
      }
    }
    return pool.remove(task);
  }

  /** The app gets back what it handed in. */
  private static Runnable taskOf(Runnable waiting) {
    return waiting instanceof Continued continued ? continued.task() : waiting;
  }

  @Override
  public void purge() {
    pool.purge();
  }

  @Override
  public int getPoolSize() {
    return pool.getPoolSize();
  }

  @Override
  public int getActiveCount() {
    return pool.getActiveCount();
  }

  @Override
  public int getLargestPoolSize() {
    return pool.getLargestPoolSize();
  }

  @Override
  public long getTaskCount() {
    return pool.getTaskCount();
  }

  @Override
  public long getCompletedTaskCount() {
    return pool.getCompletedTaskCount();
  }

  @Override
  public String toString() {
    return pool.toString();
  }
}
