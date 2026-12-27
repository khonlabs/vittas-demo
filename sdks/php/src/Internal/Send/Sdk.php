<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Send;

use Illuminate\Contracts\Foundation\Application;
use Illuminate\Contracts\Foundation\CachesConfiguration;
use Throwable;
use Vitthas\Laravel\Internal\Core\Code;
use Vitthas\Laravel\Internal\Core\Entry;
use Vitthas\Laravel\Internal\Core\Safely;
use Vitthas\Laravel\Internal\Core\Step;
use Vitthas\Laravel\Internal\Metrics\Instruments;
use Vitthas\Laravel\Internal\Metrics\ProcessMetrics;
use Vitthas\Laravel\Internal\Web\OctaneSteps;

/** Everything of the SDK that exists once in a process. */
final class Sdk
{
    /** The same in every SDK of Vitthas. Packing checks it. */
    public const VERSION = '0.8.0';

    /** The spans and metrics that the SDK makes itself. */
    private const SCOPE = ['name' => 'vitthas/laravel', 'version' => self::VERSION];

    /** In seconds. A command that listens for something can run for weeks. */
    private const LONG = 5;

    private static ?self $running = null;

    public readonly Outbox $outbox;

    public readonly Instruments $instruments;

    private readonly Shared $shared;

    private readonly Connection $connection;

    private readonly Sender $sender;

    private readonly ProcessMetrics $process;

    /** @var list<array{key: string, value: array<string, string|float|bool>}>|null */
    private ?array $resource = null;

    private float $sentAt;

    /** What the app measures itself, such as with a query, must not start sending again. */
    private bool $isSending = false;

    private function __construct(
        private Application $app,
        public readonly Settings $settings,
    ) {
        $endpoint = $settings->endpoint();
        $this->shared = new Shared($app->storagePath('framework/cache'), $app->basePath());
        $this->connection = new Connection($endpoint, $this->shared);
        $this->sender = new Sender($endpoint, $settings->apiKey(), $this->connection);
        $this->instruments = new Instruments;
        $this->process = new ProcessMetrics($this->instruments, $this->shared);
        $this->sentAt = microtime(true);
        $this->outbox = new Outbox(Safely::listener($this->flushLongWork(...)));
    }

    /**
     * Gives nothing when the app is not going to be measured. Measuring must never stop an app from starting,
     * so wrong settings only cause a warning.
     */
    public static function start(Application $app): ?self
    {
        self::$running = null;
        try {
            $values = $app->make('config')->get('vitthas');
            $settings = new Settings(is_array($values) ? $values : []);
            // Tests of an app read the same `.env`, and what they do is not what its users do
            if ($settings->isDisabled() || $app->runningUnitTests()) {
                return null;
            }
            if ($settings->apiKey() === '') {
                self::warnOnce($app);

                return null;
            }
            Code::startsAt($app->basePath());

            return self::$running = new self($app, $settings);
        } catch (Throwable $mistake) {
            Safely::warn('Could not start. Your app keeps running without sending anything: '.$mistake->getMessage());

            return null;
        }
    }

    public static function running(): ?self
    {
        return self::$running;
    }

    /** PHP starts the app again for every request, and one warning is enough. */
    private static function warnOnce(Application $app): void
    {
        $shared = new Shared($app->storagePath('framework/cache'), $app->basePath());
        if (($shared->read('no-key')['until'] ?? 0) > time()) {
            return;
        }
        $shared->write('no-key', ['until' => time() + 3600]);
        Safely::warn('No API key is set, so nothing is sent. Put the variables from the Connect page into .env'
            .($app instanceof CachesConfiguration && $app->configurationIsCached() ? ', and run php artisan config:cache again' : ''));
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

    /** Sends what a long job or command has so far. A request has its answer before anything is sent. */
    private function flushLongWork(int $size): void
    {
        $isDue = $size >= 2 * Outbox::BATCH || microtime(true) - $this->sentAt >= self::LONG;
        if ($isDue && PHP_SAPI === 'cli' && ! OctaneSteps::isRunning()) {
            $this->flush();
        }
    }

    /** Sends what waits, but not after every one of many short jobs. */
    public function flushSometimes(): void
    {
        if ($this->outbox->size() >= Outbox::BATCH || microtime(true) - $this->sentAt >= 1) {
            $this->flush();
        }
    }

    /** Sends everything that waits. Takes at most two seconds. */
    public function flush(): void
    {
        if ($this->isSending) {
            return;
        }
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
        // What this process measured is gone with it, so there is no point in keeping it for later
        if ($this->connection->isPaused() && ! $this->livesLong()) {
            return;
        }
        $this->process->measure($this->livesLong());
        $this->addSpans();
        $this->addLines();
        $this->addMetrics();
        $this->sender->send();
    }

    private function addSpans(): void
    {
        foreach ($this->outbox->takeSteps() as $steps) {
            $spans = array_map(static fn (Step $step) => $step->toSpan(), $steps);
            $this->add(Signal::Traces, 'resourceSpans', 'scopeSpans', [['scope' => self::SCOPE, 'spans' => $spans]]);
        }
    }

    private function addLines(): void
    {
        $byLogger = $this->outbox->takeLines();
        if ($byLogger !== []) {
            $scopes = array_map(
                static fn (string $logger, array $lines) => ['scope' => ['name' => $logger], 'logRecords' => $lines],
                array_keys($byLogger),
                $byLogger,
            );
            $this->add(Signal::Logs, 'resourceLogs', 'scopeLogs', $scopes);
        }
    }

    private function addMetrics(): void
    {
        $metrics = $this->instruments->take();
        if ($metrics !== [] && $this->settings->sends(Signal::Metrics)) {
            $this->add(Signal::Metrics, 'resourceMetrics', 'scopeMetrics', [['scope' => self::SCOPE, 'metrics' => $metrics]]);
        }
    }

    /** @param  list<array<string, mixed>>  $scopes */
    private function add(Signal $signal, string $resources, string $name, array $scopes): void
    {
        $this->resource ??= AppResource::describe($this->app, $this->settings, $this->shared);
        $this->sender->add($signal, [
            $resources => [['resource' => ['attributes' => $this->resource], $name => $scopes]],
        ]);
    }
}
