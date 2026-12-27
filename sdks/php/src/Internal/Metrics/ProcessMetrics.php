<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Metrics;

use Vitthas\Laravel\Internal\Core\Entry;
use Vitthas\Laravel\Internal\Send\Shared;

/**
 * What a slow request cannot tell about itself, because PHP as a whole is short of something.
 * PHP-FPM is measured as one pool, by whichever of its requests ends when it is time.
 */
final class ProcessMetrics
{
    /** In seconds. Often enough to see a short peak, and rare enough to cost nothing. */
    private const INTERVAL = 30;

    private float $dueAt;

    /** @var array{at?: float, cpu?: array<int, float>} */
    private array $last = [];

    /** How long the processes of this request or job have freed memory for, in seconds. */
    private static float $collected = 0;

    public function __construct(
        private readonly Instruments $instruments,
        private readonly Shared $shared,
    ) {
        // A command that ends before this says nothing about the app as a whole
        $this->dueAt = microtime(true) + self::INTERVAL;
    }

    /** Keeps the time that PHP took to free memory with the request or job that waited for it. */
    public function measureCollections(): void
    {
        if (PHP_VERSION_ID < 80300) {
            return;
        }
        $seconds = gc_status()['collector_time'];
        $added = $seconds - self::$collected;
        self::$collected = $seconds;
        if ($added > 0 && Entry::current() !== null) {
            $this->instruments->record('php.gc.duration', 's', 'How long it takes to free memory', $added);
        }
    }

    public function measure(bool $isAlone): void
    {
        $now = microtime(true);
        if (! $isAlone) {
            $this->last = $this->shared->read('process');
            $this->dueAt = ($this->last['at'] ?? 0) + self::INTERVAL;
        }
        if ($now < $this->dueAt) {
            return;
        }
        $this->dueAt = $now + self::INTERVAL;
        $pool = $isAlone || ! function_exists('fpm_get_status') ? false : fpm_get_status();
        $processes = $pool === false ? [(int) getmypid()] : array_column($pool['procs'], 'pid');
        $this->measureMemory($processes);
        $this->measureProcessor($processes, $now);
        if ($pool !== false) {
            $this->measurePool($pool);
        }
        $this->instruments->readAll();
        if (! $isAlone) {
            $this->shared->write('process', $this->last);
        }
    }

    /** @param  list<int>  $processes */
    private function measureMemory(array $processes): void
    {
        $bytes = 0;
        foreach ($processes as $process) {
            // The code that all processes of a pool share is not counted again for each of them
            $status = (string) @file_get_contents("/proc/{$process}/status");
            $bytes += preg_match('/^RssAnon:\s+(\d+) kB$/m', $status, $found) === 1 ? (int) $found[1] * 1024 : 0;
        }
        $this->instruments->set(
            'process.memory.usage',
            'By',
            'Memory that the process holds',
            // What PHP took from the system is the best that is known without Linux
            $bytes === 0 ? memory_get_usage(true) : $bytes,
        );
    }

    /** @param  list<int>  $processes */
    private function measureProcessor(array $processes, float $now): void
    {
        $ticks = [];
        foreach ($processes as $process) {
            // The name comes first and can have spaces in it
            $status = (string) @file_get_contents("/proc/{$process}/stat");
            $fields = explode(' ', substr($status, (int) strrpos($status, ')') + 2));
            if (isset($fields[12])) {
                $ticks[$process] = (float) $fields[11] + (float) $fields[12];
            }
        }
        $processors = (int) preg_match_all('/^cpu\d+/m', (string) @file_get_contents('/proc/stat'));
        $before = $this->last;
        $this->last = ['at' => $now, 'cpu' => $ticks];
        if ($processors === 0 || ! isset($before['at'], $before['cpu'])) {
            return;
        }
        $used = 0;
        foreach ($ticks as $process => $total) {
            $used += max(0, $total - ($before['cpu'][$process] ?? 0));
        }
        // Linux counts 100 ticks in a second on every machine that PHP runs on
        $share = $used / 100 / ($now - $before['at']) / $processors;
        $this->instruments->set(
            'process.cpu.utilization',
            '1',
            'Share of all processors of the machine',
            min($share, 1),
        );
    }

    /** @param  array<string, mixed>  $pool */
    private function measurePool(array $pool): void
    {
        foreach (['active', 'idle'] as $state) {
            $this->instruments->set(
                'php.fpm.process.count',
                '{process}',
                'Processes that take requests',
                (float) $pool["{$state}-processes"],
                ['php.fpm.process.state' => $state],
            );
        }
        $this->instruments->set(
            'php.fpm.queue.length',
            '{request}',
            'Requests that wait until a process is free',
            (float) $pool['listen-queue'],
        );
    }
}
