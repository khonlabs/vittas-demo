<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Metrics;

/**
 * The processes of PHP-FPM that take the requests of this app.
 *
 * PHP has `fpm_get_status()` to tell about them, but in many versions it ends the process when several requests
 * ask at the same time. So Linux says what it can, and PHP is only asked where that is safe.
 */
final class FpmPool
{
    /** `www` for a process that is called `php-fpm: pool www`, and null outside of PHP-FPM. */
    public static function name(): ?string
    {
        if (PHP_SAPI !== 'fpm-fcgi') {
            return null;
        }

        return preg_match('/: pool (.+)$/', self::titleOf('/proc/self'), $found) === 1 ? $found[1] : 'fpm';
    }

    /**
     * Finds the process itself and those that share its work.
     *
     * @return list<int>
     */
    public static function processes(): array
    {
        $own = [(int) getmypid()];
        if (self::name() === null) {
            return $own;
        }
        // Another version of PHP on the same machine can have a pool with the same name
        $title = self::titleOf('/proc/self');
        $parent = self::parentOf('/proc/self');
        $pool = array_filter(
            glob('/proc/[0-9]*') ?: [],
            static fn (string $process) => self::titleOf($process) === $title && self::parentOf($process) === $parent,
        );

        return $title === '' || $pool === []
            ? $own
            : array_map(static fn (string $process) => (int) basename($process), array_values($pool));
    }

    /**
     * Says how many processes work, how many have nothing to do, and how many requests wait for one.
     *
     * @return array{active: int, idle: int, waiting: int}|null
     */
    public static function load(): ?array
    {
        $status = PHP_SAPI === 'fpm-fcgi' && self::isSafeToAsk() ? fpm_get_status() : false;
        if ($status === false) {
            return null;
        }
        // PHP also has a number for each state, but those are wrong for a moment while a process changes its state
        $idle = count(array_keys(array_column($status['procs'], 'state'), 'Idle', true));

        return ['active' => count($status['procs']) - $idle, 'idle' => $idle, 'waiting' => $status['listen-queue']];
    }

    /** The last known crash was fixed in PHP 8.4.28 and 8.5.13, and never in 8.2 and 8.3. */
    public static function isSafeToAsk(int $version = PHP_VERSION_ID): bool
    {
        return $version >= 80513 || ($version >= 80428 && $version < 80500);
    }

    private static function titleOf(string $process): string
    {
        return rtrim((string) @file_get_contents("{$process}/cmdline"), "\0 ");
    }

    private static function parentOf(string $process): string
    {
        $status = (string) @file_get_contents("{$process}/status");

        return preg_match('/^PPid:\s+(\d+)$/m', $status, $found) === 1 ? $found[1] : '';
    }
}
