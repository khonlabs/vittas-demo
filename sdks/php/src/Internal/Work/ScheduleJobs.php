<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Work;

use Illuminate\Console\Events\ScheduledTaskFailed;
use Illuminate\Console\Events\ScheduledTaskFinished;
use Illuminate\Console\Events\ScheduledTaskStarting;
use Illuminate\Console\Scheduling\CallbackEvent;
use Illuminate\Console\Scheduling\Event;
use Illuminate\Contracts\Foundation\Application;
use Vitthas\Laravel\Internal\Core\Code;
use Vitthas\Laravel\Internal\Core\Failure;
use Vitthas\Laravel\Internal\Core\Safely;

/** Every run of what is in the schedule of the app. */
final class ScheduleJobs
{
    /** Such as `'/usr/bin/php8.4' 'artisan' orders:close --force`. */
    private const COMMAND = '/^\S+ [\'"]?artisan[\'"]? (?<command>\S+)/';

    public static function watch(Application $app, Jobs $jobs, Commands $commands): void
    {
        $events = $app->make('events');
        $events->listen(ScheduledTaskStarting::class, Safely::listener(static function (ScheduledTaskStarting $event) use ($jobs, $commands): void {
            $task = $event->task;
            $command = self::commandOf($task);
            // Work in the background ends in another process, and nobody knows here when that is
            if (! $task->runInBackground && ($command === null || ! $commands->measuresItself($command))) {
                $jobs->begin($task, self::nameOf($task, $command), 'scheduled task');
            }
        }));
        $events->listen(ScheduledTaskFinished::class, Safely::listener(static function (ScheduledTaskFinished $event) use ($jobs): void {
            // When it did not work, Laravel says so right after this
            if ((int) $event->task->exitCode === 0) {
                $jobs->end($event->task);
            }
        }));
        $events->listen(ScheduledTaskFailed::class, Safely::listener(static function (ScheduledTaskFailed $event) use ($jobs): void {
            $jobs->end($event->task, $event->exception);
            // A command that measures itself has said why it failed, and this only says that it did
            Failure::of($event->exception);
        }));
    }

    private static function commandOf(Event $task): ?string
    {
        return preg_match(self::COMMAND, (string) $task->command, $found) === 1 ? $found['command'] : null;
    }

    private static function nameOf(Event $task, ?string $command): string
    {
        if ($command !== null) {
            return $command;
        }
        $description = (string) $task->description;
        if ($description !== '') {
            // Laravel describes a job by its class
            return class_exists($description) ? Code::nameOf($description) : $description;
        }

        // The arguments of a program can have a password in them
        return $task instanceof CallbackEvent
            ? 'scheduled function'
            : basename(explode(' ', trim((string) $task->command), 2)[0], "'");
    }
}
