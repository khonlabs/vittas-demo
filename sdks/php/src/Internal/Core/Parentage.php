<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Core;

/** The step of another service, or of an earlier request, that a request or job goes on from. */
final class Parentage
{
    private const HEADER = '/^(?!ff)[\da-f]{2}-(?!0{32})([\da-f]{32})-(?!0{16})([\da-f]{16})-[\da-f]{2}(?=-|$)/D';

    /** A trace with a longer gap in the middle says little about either end, so the job gets a trace of its own. */
    private const MAX_WAIT = 60_000;

    private function __construct(
        public readonly string $traceId,
        public readonly string $spanId,
    ) {}

    /** Reads the header `traceparent`, which the W3C defines. */
    public static function from(?string $header): ?self
    {
        return $header !== null && preg_match(self::HEADER, $header, $found) === 1
            ? new self($found[1], $found[2])
            : null;
    }

    /** The same for a message that may have waited in a queue for a long time. */
    public static function afterWaiting(?string $header, float $waited): ?self
    {
        return $waited > self::MAX_WAIT ? null : self::from($header);
    }

    /** What lets whoever gets a request or message go on with the trace of a step. */
    public static function to(Step $step): string
    {
        return "00-{$step->entry->traceId}-{$step->id()}-01";
    }
}
