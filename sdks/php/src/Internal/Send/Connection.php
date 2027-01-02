<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Send;

use Vittas\Laravel\Internal\Core\Safely;

/**
 * Sending to one receiver. Reports when it starts to fail and when it works again, not on every request,
 * which would bury the app's own log. While it fails, only one request in a while tries again,
 * so a receiver that is gone does not keep the workers of PHP busy.
 */
final class Connection
{
    /** In seconds. It doubles after each try. */
    private const LONGEST_PAUSE = 30;

    /** In seconds. More than sending can take. */
    private const LONGEST_TRY = 3;

    private const REJECTED_KEY = [401, 403];

    /** @var array{failures?: int, until?: float} what goes wrong is the same for every kind of data */
    private array $state = [];

    /** How many steps, lines and numbers found no room, since everything worked the last time. */
    private int $lost = 0;

    public function __construct(
        private readonly string $target,
        private readonly Shared $shared,
        /** Nobody waits for this process, so it can take its time. */
        private readonly bool $isInBackground = false,
    ) {}

    /** Processes that answer requests stop sending sooner, which must not cost the others their data. */
    private function file(): string
    {
        return $this->isInBackground ? 'connection-background' : 'connection';
    }

    /** Reads what other processes have found out. */
    public function load(): void
    {
        /** @var array{failures?: int, until?: float} $state */
        $state = $this->shared->read($this->file());
        $this->state = $state;
    }

    public function isPaused(): bool
    {
        $left = ($this->state['until'] ?? 0) - microtime(true);

        // More than that means that someone changed the clock
        return $left > 0 && $left <= self::LONGEST_PAUSE;
    }

    /**
     * Keeps the other processes from trying as well when it failed before. They would all wait for the same receiver,
     * and nobody would be left to work for the app.
     */
    public function startTrying(): void
    {
        if (($this->state['failures'] ?? 0) > 0) {
            $this->state['until'] = microtime(true) + self::LONGEST_TRY;
            $this->shared->write($this->file(), $this->state);
        }
    }

    /** Whether sending the same again later can work. */
    public static function isTemporary(int $status): bool
    {
        // Some proxies, such as Traefik, answer 404 while the service behind them restarts.
        // 500 is a mistake of Vittas, which it would make again with the same data.
        return in_array($status, [0, 404, 429], true) || $status > 500;
    }

    /**
     * Remembers how it went.
     *
     * @param  array<string, int>  $answers  the status for each kind of data, or 0 when there was no answer
     * @param  bool  $isSlow  whether it took so long that others should not try right now
     */
    public function report(array $answers, bool $isSlow = false): void
    {
        $problem = null;
        foreach ($answers as $status) {
            if ($status >= 200 && $status < 300) {
                continue;
            }
            if (self::isTemporary($status) || in_array($status, self::REJECTED_KEY, true)) {
                $problem ??= $this->explain($status);
            } else {
                // This is about one batch, such as a large one. Others get through before and after it, so nothing has
                // stopped or works again.
                Safely::warnOnce($this->explain($status));
            }
        }
        if ($isSlow && ! $this->isInBackground) {
            $problem ??= "{$this->target} takes long to answer."
                .' Some data is left out, so that your app does not have to wait for it.';
        }
        $before = $this->state['failures'] ?? 0;
        if ($problem === null && $before === 0) {
            return;
        }
        $failures = $problem === null ? 0 : min($before + 1, 10);
        $pause = $problem === null ? 0 : min(2 ** ($failures - 1), self::LONGEST_PAUSE);
        $this->state = ['failures' => $failures, 'until' => microtime(true) + $pause];
        $this->shared->write($this->file(), $this->state);
        if ($problem === null) {
            $lost = $this->lost > 0 ? ', and '.number_format($this->lost).' steps, lines or numbers are lost' : '';
            $this->lost = 0;
            Safely::warn("Sending data works again{$lost}");
        } elseif ($before === 0) {
            Safely::warn($problem);
        }
    }

    public function dropped(int $count): void
    {
        $this->lost += $count;
        Safely::warnOnce("More data is waiting for {$this->target} than the app should keep in memory,"
            .' so new data is dropped for now');
    }

    private function explain(int $status): string
    {
        return match (true) {
            $status === 0 => "Cannot send data to {$this->target}. Check that Vittas is running and the address is right."
                .' Your app keeps working as usual.',
            in_array($status, self::REJECTED_KEY, true) => 'The API key is wrong or has been revoked.'
                ." Find the key on your project's Connect page.",
            default => "{$this->target} answered HTTP {$status} instead of accepting data",
        };
    }
}
