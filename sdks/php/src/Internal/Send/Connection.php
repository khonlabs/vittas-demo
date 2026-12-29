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

    /** The other kinds of data can't get through either, so there is no point in saying it three times. */
    private const EVERYTHING = '*';

    /** @var array{problems?: list<string>, failures?: int, until?: float} */
    private array $state = [];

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
        /** @var array{problems?: list<string>, failures?: int, until?: float} $state */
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
        $known = $this->state['problems'] ?? [];
        $problems = $known;
        $found = null;
        foreach ($answers as $signal => $status) {
            if ($status >= 200 && $status < 300) {
                $problems = array_diff($problems, [$signal, self::EVERYTHING]);

                continue;
            }
            [$about, $message] = $this->explain($signal, $status);
            $found ??= in_array($about, $problems, true) || in_array(self::EVERYTHING, $problems, true) ? null : $message;
            $problems[] = $about;
        }
        if ($isSlow && ! $this->isInBackground) {
            $found ??= in_array(self::EVERYTHING, $known, true) ? null : "{$this->target} takes long to answer."
                .' Some data is left out, so that your app does not have to wait for it.';
            $problems[] = self::EVERYTHING;
        }
        $problems = array_values(array_unique($problems));
        if ($problems === [] && $known === []) {
            return;
        }
        $isPaused = in_array(self::EVERYTHING, $problems, true);
        $failures = $isPaused ? min(($this->state['failures'] ?? 0) + 1, 10) : 0;
        $pause = $isPaused ? min(2 ** ($failures - 1), self::LONGEST_PAUSE) : 0;
        $this->state = ['problems' => $problems, 'failures' => $failures, 'until' => microtime(true) + $pause];
        $this->shared->write($this->file(), $this->state);
        if ($found !== null) {
            Safely::warn($found);
        } elseif ($problems === []) {
            Safely::warn('Sending data works again');
        }
    }

    /** @return array{string, string} */
    private function explain(string $signal, int $status): array
    {
        return match (true) {
            $status === 0 => [
                self::EVERYTHING,
                "Cannot send data to {$this->target}. Check that Vittas is running and the address is right."
                    .' Your app keeps working as usual.',
            ],
            $status === 401, $status === 403 => [
                self::EVERYTHING,
                "The API key is wrong or has been revoked. Find the key on your project's Connect page.",
            ],
            default => [
                self::isTemporary($status) ? self::EVERYTHING : $signal,
                "{$this->target} answered HTTP {$status} instead of accepting {$signal}",
            ],
        };
    }
}
