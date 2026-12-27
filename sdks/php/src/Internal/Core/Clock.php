<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Core;

/** Nanoseconds since 1970. */
final class Clock
{
    /** What to add to the time of the clock that never jumps. */
    private static ?int $offset = null;

    public static function now(): int
    {
        return hrtime(true) + (self::$offset ??= self::offset());
    }

    /** A process can run for weeks, and its two clocks slowly drift apart. */
    public static function adjust(): void
    {
        self::$offset = self::offset();
    }

    public static function fromSeconds(float $seconds): int
    {
        return (int) round($seconds * 1e6) * 1000;
    }

    public static function fromMilliseconds(float $milliseconds): int
    {
        return (int) ($milliseconds * 1e6);
    }

    public static function toMilliseconds(int $time): float
    {
        return $time / 1e6;
    }

    private static function offset(): int
    {
        return self::fromSeconds(microtime(true)) - hrtime(true);
    }
}
