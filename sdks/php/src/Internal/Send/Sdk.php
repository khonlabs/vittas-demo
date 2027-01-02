<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Send;

use Illuminate\Contracts\Foundation\Application;
use Illuminate\Contracts\Foundation\CachesConfiguration;
use Throwable;
use Vittas\Laravel\Internal\Core\Code;
use Vittas\Laravel\Internal\Core\Entry;
use Vittas\Laravel\Internal\Core\Otlp;
use Vittas\Laravel\Internal\Core\Safely;
use Vittas\Laravel\Internal\Core\Step;
use Vittas\Laravel\Internal\Metrics\Instruments;
use Vittas\Laravel\Internal\Metrics\ProcessMetrics;
use Vittas\Laravel\Internal\Web\OctaneSteps;

/** Everything of the SDK that exists once in a process. */
final class Sdk
{
    /** The same in every SDK of Vittas. Packing checks it. */
    public const VERSION = '0.14.0';

    /** The spans and metrics that the SDK makes itself. */
    private const SCOPE = ['name' => 'vittas/laravel', 'version' => self::VERSION];

    /** In seconds. A command that listens for something can run for weeks. */
    private const LONG = 5;

    private static ?self $running = null;

    private readonly Outbox $outbox;

    private readonly Instruments $instruments;

    private readonly Connection $connection;

    private Sender $sender;

    private readonly ProcessMetrics $process;

    /** Which app all of this is about, in JSON. */
    private ?string $resource = null;

    private float $sentAt;

    /** The process that all of this is about. */
    private int $processId;

    /** What the app measures itself, such as with a query, must not start sending again. */
    private bool $isSending = false;

    /** Whether a worker goes from job to job, and says itself when it has time. */
    private bool $isInLoop = false;

    private function __construct(
        private readonly Application $app,
        public readonly Settings $settings,
        private readonly Shared $shared,
    ) {
        $this->connection = new Connection($settings->endpoint(), $this->shared, ! self::isWaitedFor());
        $this->sender = $this->newSender();
        $this->instruments = new Instruments;
        $this->process = new ProcessMetrics($this->instruments, $this->shared);
        $this->sentAt = microtime(true);
        $this->processId = (int) getmypid();
        $this->outbox = new Outbox(Safely::listener($this->makeRoom(...)));
    }

    /**
     * Gives nothing when the app is not going to be measured. Measuring must never stop an app from starting,
     * so wrong settings only cause a warning.
     */
    public static function start(Application $app): ?self
    {
        self::$running = null;
        try {
            $shared = new Shared($app->storagePath('framework/cache'), $app->basePath());
            Safely::rememberIn($shared);
            $values = $app->make('config')->get('vittas');
            $settings = new Settings(is_array($values) ? $values : []);
            // Tests of an app read the same `.env`, and what they do is not what its users do
            if ($settings->isDisabled() || $app->runningUnitTests()) {
                return null;
            }
            if ($settings->apiKey() === '') {
                Safely::warnOnce('No API key is set, so nothing is sent. Put the variables from the Connect page into .env'
                    .($app instanceof CachesConfiguration && $app->configurationIsCached() ? ', and run php artisan config:cache again' : ''));

                return null;
            }
            Code::startsAt($app->basePath());

            return self::$running = new self($app, $settings, $shared);
        } catch (Throwable $mistake) {
            Safely::warnOnce('Could not start. Your app keeps running without sending anything: '.$mistake->getMessage());

            return null;
        }
    }

    public static function running(): ?self
    {
        return self::$running;
    }

    private function newSender(): Sender
    {
        return new Sender($this->settings->endpoint(), $this->settings->apiKey(), $this->connection);
    }

    public function outbox(): Outbox
    {
        $this->dropInherited();

        return $this->outbox;
    }

    public function instruments(): Instruments
    {
        $this->dropInherited();
        // A command can count for weeks without a step or a line of a log
        $this->flushLongWork();

        return $this->instruments;
    }

    /**
     * A copy of the process, which `pcntl_fork` makes, also has a copy of everything that waits, and shares the
     * connections. Both belong to the original.
     */
    private function dropInherited(): void
    {
        if ($this->processId !== getmypid()) {
            $this->processId = (int) getmypid();
            $this->outbox->take();
            $this->instruments->take();
            $this->sender = $this->newSender();
        }
    }

    /** Whether this process goes on after a request or job, instead of starting from nothing each time. */
    public function livesLong(): bool
    {
        return PHP_SAPI === 'cli' || OctaneSteps::isRunning();
    }

    /** Ends what belongs to a request or job. It was decided before, and can have work after that. */
    public function endEntry(Entry $entry): void
    {
        $this->process->measureCollections();
        $entry->close();
    }

    /** Whether this process answers requests. */
    private static function isWaitedFor(): bool
    {
        return PHP_SAPI !== 'cli' || OctaneSteps::isRunning();
    }

    /** Whether sending in the middle of the work does no harm. */
    private function canSendNow(): bool
    {
        return ! self::isWaitedFor() && ! $this->isInLoop;
    }

    /**
     * A worker stops when a job takes longer than its timeout, and still counts right after the job. So nothing is sent
     * until it looks for the next one.
     */
    public function waitForNextJob(): void
    {
        $this->isInLoop = true;
    }

    public function endLoop(): void
    {
        $this->isInLoop = false;
    }

    /** After a job of a queue. */
    public function endJob(): void
    {
        if (! $this->isInLoop) {
            // Such as `queue:work --once`, or a command that asks for one job at a time
            $this->flushSometimes();
        }
    }

    /** Something was added to what waits. */
    private function makeRoom(): void
    {
        if (! $this->outbox->isFull()) {
            $this->flushLongWork();
        } elseif ($this->canSendNow()) {
            $this->flush();
        } elseif (! $this->isSending) {
            // Someone waits, so this is only packed, which takes a tenth of the memory
            $this->connection->load();
            $this->pack();
        }
    }

    /** Sends what a long job or command has so far. */
    private function flushLongWork(): void
    {
        if (microtime(true) - $this->sentAt >= self::LONG && $this->canSendNow()) {
            $this->flush();
        }
    }

    /** Sends what waits, but not after every one of many short jobs. */
    public function flushSometimes(): void
    {
        if ($this->outbox->hasBatch() || microtime(true) - $this->sentAt >= 1) {
            $this->flush();
        }
    }

    /** Sends everything that waits. Takes at most two seconds. */
    public function flush(): void
    {
        if ($this->isSending) {
            return;
        }
        $this->dropInherited();
        $this->isSending = true;
        try {
            $this->sendAll();
        } finally {
            $this->isSending = false;
            $this->sentAt = microtime(true);
        }
    }

    private function sendAll(): void
    {
        $this->connection->load();
        if ($this->isPointless()) {
            return;
        }
        $this->process->measure($this->livesLong());
        $this->pack();
        $metrics = $this->instruments->take();
        if ($metrics !== [] && $this->settings->sends(Signal::Metrics)) {
            $this->add(Signal::Metrics, 'resourceMetrics', 'scopeMetrics', count($metrics), [
                self::scope(self::SCOPE, 'metrics', array_map(Otlp::json(...), $metrics)),
            ]);
        }
        $this->sender->send();
    }

    /** What a process measured is gone with it, so there is no point in keeping it for a later try. */
    private function isPointless(): bool
    {
        return $this->connection->isPaused() && ! $this->livesLong();
    }

    /** Turns what waits into what is sent. */
    private function pack(): void
    {
        [$steps, $lines] = $this->outbox->take();
        if ($this->isPointless()) {
            return;
        }
        foreach (array_chunk($steps, Outbox::BATCH) as $batch) {
            $spans = array_map(static fn (Step $step) => Otlp::json($step->toSpan()), $batch);
            $this->add(Signal::Traces, 'resourceSpans', 'scopeSpans', count($batch), [self::scope(self::SCOPE, 'spans', $spans)]);
        }
        if ($lines !== []) {
            $this->add(Signal::Logs, 'resourceLogs', 'scopeLogs', array_sum(array_map(count(...), $lines)), array_map(
                static fn (string|int $logger, array $lines) => self::scope(['name' => (string) $logger], 'logRecords', $lines),
                array_keys($lines),
                $lines,
            ));
        }
    }

    /**
     * @param  array<string, string>  $scope
     * @param  list<string>  $items  in JSON
     */
    private static function scope(array $scope, string $name, array $items): string
    {
        return '{"scope":'.Otlp::json($scope).",\"{$name}\":[".implode(',', $items).']}';
    }

    /** @param  list<string>  $scopes  in JSON */
    private function add(Signal $signal, string $resources, string $name, int $count, array $scopes): void
    {
        $this->resource ??= AppResource::describe($this->app, $this->settings, $this->shared);
        $this->sender->add(
            $signal,
            "{\"{$resources}\":[{\"resource\":{\"attributes\":{$this->resource}},\"{$name}\":[".implode(',', $scopes).']}]}',
            $count,
        );
    }
}
