<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Core;

use OpenTelemetry\API\Trace\Span;

/** The step of another service, or of an earlier request, that a request or job goes on from. */
final class Parentage
{
    private const HEADER = '/^(?!ff)[\da-f]{2}-(?!0{32})([\da-f]{32})-(?!0{16})([\da-f]{16})-([\da-f]{2})(?=-|$)/D';

    /** A trace with a longer gap in the middle says little about either end, so the job gets a trace of its own. */
    private const MAX_WAIT = 60_000;

    /** The only flag that says something about the trace, and not about how its ID was made. */
    private const SAMPLED = 1;

    private static ?bool $hasOpenTelemetry = null;

    private function __construct(
        public readonly string $traceId,
        public readonly string $spanId,
        public readonly bool $isSampled,
    ) {}

    /** Reads the header `traceparent`, which the W3C defines. */
    public static function from(?string $header): ?self
    {
        return $header !== null && preg_match(self::HEADER, $header, $found) === 1
            ? new self($found[1], $found[2], (hexdec($found[3]) & self::SAMPLED) !== 0)
            : null;
    }

    /** The same for a message that may have waited in a queue for a long time. */
    public static function afterWaiting(?string $header, float $waited): ?self
    {
        return $waited > self::MAX_WAIT ? null : self::from($header);
    }

    /**
     * What lets whoever gets a request or message go on with the trace of a step. Others keep it when the app's own
     * OpenTelemetry does, or else when whoever started the trace said so. Otherwise an app that keeps 1% of its traces
     * would suddenly keep all. Vittas gets every step anyway.
     */
    public static function to(Step $step): string
    {
        $flags = self::decisionOfApp() ?? $step->entry->isSampled ? '01' : '00';

        return "00-{$step->entry->traceId}-{$step->id()}-{$flags}";
    }

    /** Whether the OpenTelemetry of the app keeps the current request or job, if it has decided that. */
    private static function decisionOfApp(): ?bool
    {
        // The app may not have the package
        self::$hasOpenTelemetry ??= class_exists(Span::class);

        return self::$hasOpenTelemetry ? Safely::run(static function (): ?bool {
            $context = Span::getCurrent()->getContext();

            return $context->isValid() ? $context->isSampled() : null;
        }) : null;
    }
}
