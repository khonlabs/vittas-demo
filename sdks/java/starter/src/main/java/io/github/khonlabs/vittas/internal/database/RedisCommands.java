package io.github.khonlabs.vittas.internal.database;

import io.github.khonlabs.vittas.internal.core.Database;
import io.github.khonlabs.vittas.internal.core.Failure;
import io.github.khonlabs.vittas.internal.core.Library;
import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.Step;
import io.lettuce.core.event.command.CommandBaseEvent;
import io.lettuce.core.event.command.CommandFailedEvent;
import io.lettuce.core.event.command.CommandListener;
import io.lettuce.core.event.command.CommandStartedEvent;
import io.lettuce.core.event.command.CommandSucceededEvent;
import io.lettuce.core.protocol.RedisCommand;

/**
 * Makes a step of each command. Only its name is sent, because a key often has the ID of a user in
 * it.
 */
final class RedisCommands implements CommandListener {

  private static final String STEP = "vittas-step";

  private final Database database;
  private final ThreadLocal<Pipeline> last = new ThreadLocal<>();

  RedisCommands(Database database) {
    this.database = database;
  }

  @Override
  public void commandStarted(CommandStartedEvent event) {
    Safely.run(() -> {
      Pipeline before = last.get();
      if (before != null && before.join(event.getCommand())) {
        event.getContext().put(STEP, before);
        return;
      }
      String name = event.getCommand().getType().toString();
      Step step = Library.start(() -> database.step(name));
      if (step == Step.NONE) {
        last.remove();
        return;
      }
      // The answer to a command that the app no longer waits for may never come
      step.endWithEntry();
      Pipeline alone = new Pipeline(step, Step.current(), event.getCommand());
      last.set(alone);
      event.getContext().put(STEP, alone);
    });
  }

  @Override
  public void commandSucceeded(CommandSucceededEvent event) {
    end(event, null);
  }

  @Override
  public void commandFailed(CommandFailedEvent event) {
    end(event, event.getCause());
  }

  private static void end(CommandBaseEvent event, Throwable thrown) {
    if (event.getContext().get(STEP) instanceof Pipeline pipeline) {
      Safely.run(() -> pipeline.leave(thrown));
    }
  }

  /**
   * Commands that a thread sends before the answer to the first one arrives. An app can send
   * thousands at once, and they are a single step.
   */
  private static final class Pipeline {

    private final Step step;
    private Step around;
    private RedisCommand<?, ?, ?> latest;
    private int size = 1;
    private int unanswered = 1;
    private Throwable failure;

    /**
     * @param around the step that sends the commands
     */
    Pipeline(Step step, Step around, RedisCommand<?, ?, ?> first) {
      this.step = step;
      this.around = around;
      this.latest = first;
    }

    /**
     * Says no when every command has its answer, or the thread works on something else now. The app
     * gets an answer a moment before the listener hears of it, so the command has to say it itself.
     */
    synchronized boolean join(RedisCommand<?, ?, ?> next) {
      if (unanswered == 0 || latest.isDone() || around != Step.current()) {
        return false;
      }
      latest = next;
      size++;
      unanswered++;
      return true;
    }

    synchronized void leave(Throwable thrown) {
      failure = failure == null ? thrown : failure;
      unanswered--;
      if (unanswered > 0) {
        return;
      }
      if (size > 1) {
        step.rename("PIPELINE " + size);
      }
      step.end(failure == null ? null : Failure.elsewhere(failure));
      // A thread of a pool remembers its last command for a long time
      around = null;
      latest = null;
    }
  }
}
