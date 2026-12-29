<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Work;

use Exception;
use Illuminate\Contracts\Foundation\Application;
use Illuminate\Queue\Events\JobQueued;
use Illuminate\Queue\Events\JobQueueing;
use Illuminate\Queue\Queue;
use Vittas\Laravel\Internal\Core\Entry;
use Vittas\Laravel\Internal\Core\Kind;
use Vittas\Laravel\Internal\Core\Layer;
use Vittas\Laravel\Internal\Core\Names;
use Vittas\Laravel\Internal\Core\Otlp;
use Vittas\Laravel\Internal\Core\Parentage;
use Vittas\Laravel\Internal\Core\Safely;
use Vittas\Laravel\Internal\Core\Step;

/** Jobs that the app puts into a queue. Each one carries the trace with it. */
final class QueueSteps
{
    /** What the SDK adds to the payload of a job. */
    public const KEY = 'vittas';

    /** These run the job in the same process, so it needs nothing to find its trace. */
    public const HERE = ['sync', 'deferred', 'background', 'null', 'failover'];

    private ?Step $step = null;

    private function __construct(private readonly Application $app) {}

    public static function watch(Application $app): void
    {
        $steps = new self($app);
        // An app can give anything as the name of a queue, such as an enum
        Queue::createPayloadUsing(static fn (mixed $connection) => Safely::run(
            static fn () => $steps->address(Otlp::text($connection)),
        ) ?? []);
        $events = $app->make('events');
        $events->listen(JobQueueing::class, Safely::listener($steps->begin(...)));
        $events->listen(JobQueued::class, Safely::listener(static function () use ($steps): void {
            $steps->step?->end();
            $steps->step = null;
        }));
    }

    private function driverOf(string $connection): string
    {
        return (string) $this->app->make('config')->get("queue.connections.{$connection}.driver", '');
    }

    /**
     * The job hangs from the step that asked for it, and not from the one that puts it into the queue. Laravel can do
     * that long after it has made the payload, never when the transaction around it fails, or without saying so
     * when there are several.
     *
     * @return array<string, array<string, string|int>>
     */
    private function address(string $connection): array
    {
        $sender = in_array($this->driverOf($connection), self::HERE, true) ? null : Entry::current()?->now();
        if ($sender === null) {
            return [];
        }
        $sender->keep();

        return [self::KEY => [
            'traceparent' => Parentage::to($sender),
            'sent_at' => (int) (microtime(true) * 1000),
        ]];
    }

    /** From here on, whatever goes wrong has to do with the queue, such as a server that does not answer. */
    private function begin(JobQueueing $event): void
    {
        $driver = $this->driverOf((string) $event->connectionName);
        if (in_array($driver, self::HERE, true) || Entry::current()?->hasRoom() !== true) {
            return;
        }
        $this->step = Step::start(
            'queue '.QueueJobs::nameOf(Otlp::text($event->payload()['displayName'] ?? 'job')),
            Layer::External,
            'queue',
            [Names::MESSAGING_SYSTEM => $driver, Names::DESTINATION => Otlp::text($event->queue ?? 'default')],
            Kind::Producer,
            isAside: true,
        );
        $this->step?->waitFor('queue', Exception::class);
    }
}
