<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Send;

use Vitthas\Laravel\Internal\Core\Safely;

/**
 * Sending to one receiver. Reports when it starts to fail and when it works again, not on every request,
 * which would bury the app's own log. While it fails, only one request in a while tries again,
 * so a receiver that is gone does not keep the workers of PHP busy.
 */
final class Connection
{
    private const FILE = 'connection';

    /** In seconds. It doubles after each try. */
    private const LONGEST_PAUSE = 30;

    /** The other kinds of data can't get through either, so there is no point in saying it three times. */
    private const EVERYTHING = '*';

    /** @var array{problems?: list<string>, failures?: int, until?: float} */
    private array $state = [];

    public function __construct(
        private readonly string $target,
        private readonly Shared $shared,
    ) {}

    /** Reads what other processes have found out. */
    public function load(): void
    {
        /** @var array{problems?: list<string>, failures?: int, until?: float} $state */
        $state = $this->shared->read(self::FILE);
        $this->state = $state;
    }

    public function isPaused(): bool
    {
        return ($this->state['until'] ?? 0) > microtime(true);
    }

    /** Whether sending the same again later can work. */
    public static function isTemporary(int $status): bool
    {
        return $status === 0 || $status === 429 || $status >= 500;
    }

    /**
     * Remembers how it went.
     *
     * @param  array<string, int>  $answers  the status for each kind of data, or 0 when there was no answer
     */
    public function report(array $answers): void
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
        $problems = array_values(array_unique($problems));
        if ($problems === [] && $known === []) {
            return;
        }
        $isPaused = in_array(self::EVERYTHING, $problems, true);
        $failures = $isPaused ? min(($this->state['failures'] ?? 0) + 1, 10) : 0;
        $pause = $isPaused ? min(2 ** ($failures - 1), self::LONGEST_PAUSE) : 0;
        $this->state = ['problems' => $problems, 'failures' => $failures, 'until' => microtime(true) + $pause];
        $this->shared->write(self::FILE, $this->state);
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
                "Cannot send data to {$this->target}. Check that Vitthas is running and the address is right."
                    .' Your app keeps working as usual.',
            ],
            $status === 401, $status === 403 => [
                self::EVERYTHING,
                "The API key is wrong or has been revoked. Find the key on your project's Connect page.",
            ],
            default => [
                $status >= 500 ? self::EVERYTHING : $signal,
                "{$this->target} answered HTTP {$status} instead of accepting {$signal}",
            ],
        };
    }
}
