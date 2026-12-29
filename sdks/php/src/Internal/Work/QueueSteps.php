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

    /** Several jobs that are sent at once share one step, and Laravel does not say when that is done. */
    private ?Step $step = null;

    private string $name = '';

    public static function watch(Application $app): void
    {
        $steps = new self;
        Queue::createPayloadUsing(static fn (?string $connection, ?string $queue, array $payload) => Safely::run(
            static fn () => $steps->address(
                (string) $app->make('config')->get("queue.connections.{$connection}.driver", ''),
                $queue ?? 'default',
                $payload,
            ),
        ) ?? []);
        $events = $app->make('events');
        // With `afterCommit`, this is long after the payload was made
        $events->listen(JobQueueing::class, Safely::listener(static fn () => $steps->push()));
        $events->listen(JobQueued::class, Safely::listener(static function () use ($steps): void {
            $steps->step?->end();
            $steps->step = null;
        }));
    }

    /** From here on, whatever goes wrong has to do with the queue, such as a server that does not answer. */
    private function push(): void
    {
        $this->step?->restart();
        $this->step?->waitFor('queue', Exception::class);
    }

    /**
     * @param  array<string, mixed>  $payload
     * @return array<string, array<string, string|int>>
     */
    private function address(string $driver, string $queue, array $payload): array
    {
        $entry = Entry::current();
        if ($entry === null || in_array($driver, self::HERE, true)) {
            return [];
        }
        $name = 'queue '.QueueJobs::nameOf((string) ($payload['displayName'] ?? 'job'));
        if ($this->step === null || $this->step->entry !== $entry || $this->name !== $name) {
            $this->step?->end();
            $this->name = $name;
            $this->step = Step::start(
                $name,
                Layer::External,
                'queue',
                [Names::MESSAGING_SYSTEM => $driver, Names::DESTINATION => $queue],
                Kind::Producer,
                isAside: true,
            );
        }

        $sender = $this->step ?? $entry->now();
        $sender->keep();

        return [self::KEY => [
            'traceparent' => Parentage::to($sender),
            'sent_at' => (int) (microtime(true) * 1000),
        ]];
    }
}
