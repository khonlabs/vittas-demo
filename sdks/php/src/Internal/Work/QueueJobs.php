<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Work;

use Illuminate\Contracts\Foundation\Application;
use Illuminate\Contracts\Queue\Job;
use Illuminate\Queue\Events\JobExceptionOccurred;
use Illuminate\Queue\Events\JobFailed;
use Illuminate\Queue\Events\JobProcessed;
use Illuminate\Queue\Events\JobProcessing;
use Illuminate\Queue\Events\JobTimedOut;
use Illuminate\Queue\Events\Looping;
use Illuminate\Queue\Events\WorkerStopping;
use Illuminate\Queue\TimeoutExceededException;
use Throwable;
use Vittas\Laravel\Internal\Core\Code;
use Vittas\Laravel\Internal\Core\Kind;
use Vittas\Laravel\Internal\Core\Names;
use Vittas\Laravel\Internal\Core\Parentage;
use Vittas\Laravel\Internal\Core\Safely;
use Vittas\Laravel\Internal\Send\Sdk;

/** Jobs that a worker takes from a queue. They continue the trace of the request that sent them. */
final class QueueJobs
{
    private ?Job $running = null;

    private function __construct(
        private readonly Application $app,
        private readonly Jobs $jobs,
        private readonly Sdk $sdk,
    ) {}

    public static function watch(Application $app, Sdk $sdk, Jobs $jobs): void
    {
        $steps = new self($app, $jobs, $sdk);
        $events = $app->make('events');
        $events->listen(JobProcessing::class, Safely::listener(
            static fn (JobProcessing $event) => $steps->begin($event->job, $event->connectionName),
        ));
        $events->listen(JobProcessed::class, Safely::listener(
            static fn (JobProcessed $event) => $steps->end($event->job),
        ));
        $events->listen(JobExceptionOccurred::class, Safely::listener(
            static fn (JobExceptionOccurred $event) => $steps->end($event->job, $event->exception),
        ));
        // A job can also say by itself that it failed, and then end as usual
        $events->listen(JobFailed::class, Safely::listener(
            static fn (JobFailed $event) => $jobs->fail($event->job, $event->exception),
        ));
        // Linux ends the worker right after this, wherever the job is
        $events->listen(JobTimedOut::class, Safely::listener(
            static fn (JobTimedOut $event) => $steps->end($event->job, TimeoutExceededException::forJob($event->job)),
        ));
        $events->listen(WorkerStopping::class, Safely::listener(static function () use ($steps, $sdk): void {
            $steps->endLost();
            $sdk->endLoop();
            $sdk->flush();
        }));
        // Comes before each time that the worker looks for a job, also when there was none for a while
        $events->listen(Looping::class, Safely::listener(static function () use ($steps, $sdk): void {
            $steps->endLost();
            $sdk->flushSometimes();
            $sdk->waitForNextJob();
        }));
    }

    private function end(Job $job, ?Throwable $thrown = null): void
    {
        $isAlone = $this->jobs->end($job, $thrown);
        if ($this->running === $job) {
            $this->running = null;
        }
        if ($isAlone) {
            $this->sdk->endJob();
        }
    }

    /** Laravel does not say that a job ended when it can't write to the table of failed jobs. */
    private function endLost(): void
    {
        if ($this->running !== null) {
            $this->end($this->running);
        }
    }

    private function begin(Job $job, string $connection): void
    {
        // A job of the driver `sync` can run inside of another one
        $this->running ??= $job;
        $payload = $job->payload();
        $sent = $payload[QueueSteps::KEY] ?? [];
        $class = $job->resolveName();
        $driver = (string) $this->app->make('config')->get("queue.connections.{$connection}.driver", $connection);
        $attributes = [
            Names::MESSAGING_SYSTEM => $driver,
            Names::JOB_QUEUE => $job->getQueue() ?? '',
            Names::JOB_ATTEMPT => $job->attempts(),
        ];
        $waited = null;
        if (is_array($sent) && is_numeric($sent['sent_at'] ?? null)) {
            // A delay was asked for, so it is not waiting
            $delay = is_numeric($payload['delay'] ?? null) ? $payload['delay'] * 1000 : 0;
            $waited = max(0, (int) (microtime(true) * 1000) - (int) $sent['sent_at'] - (int) $delay);
            if ($job->attempts() <= 1) {
                $attributes[Names::JOB_WAITED] = $waited;
            }
        }
        $this->jobs->begin(
            $job,
            self::nameOf($class),
            'queued job',
            class_exists($class) ? $class : null,
            array_filter($attributes, static fn (string|int $value) => $value !== ''),
            is_array($sent) ? Parentage::afterWaiting($sent['traceparent'] ?? null, $waited ?? 0) : null,
            Kind::Consumer,
            isMessage: ! in_array($driver, QueueSteps::HERE, true),
        );
    }

    /** Laravel calls a function that was put into a queue `Closure (web.php:41)`. */
    public static function nameOf(string $class): string
    {
        return str_starts_with($class, 'Closure') ? $class : Code::nameOf($class);
    }
}
