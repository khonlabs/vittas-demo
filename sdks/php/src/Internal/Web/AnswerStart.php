<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Web;

use Vittas\Laravel\Internal\Core\Clock;
use Vittas\Laravel\Internal\Core\Safely;
use Vittas\Laravel\Internal\Core\Step;

/**
 * When the answer to a request left PHP, and as what.
 *
 * PHP holds the headers back until the first part of the body goes out or someone calls `flush()`, and tells it then.
 */
final class AnswerStart
{
    private ?int $headersAt = null;

    private ?int $firstPartAt = null;

    private ?string $contentType = null;

    /** PHP keeps one function for this. Called before the app handles the request, so that one of the app replaces ours. */
    public static function watch(): self
    {
        $start = new self;
        header_register_callback(Safely::listener(static fn () => $start->headersGoOut()));

        return $start;
    }

    private function headersGoOut(): void
    {
        $this->headersAt = Clock::now();
        $this->contentType = self::contentType();
        // The first three are this function and what it was wrapped in
        $caller = debug_backtrace(DEBUG_BACKTRACE_IGNORE_ARGS, 4)[3] ?? [];
        // With `flush()`, the headers go out alone. Anything else that sends them has a part of the body for the caller
        if (($caller['function'] ?? null) !== 'flush' || isset($caller['class'])) {
            $this->firstPartAt = $this->headersAt;
        }
    }

    private static function contentType(): ?string
    {
        foreach (headers_list() as $header) {
            [$name, $value] = explode(':', $header, 2);
            if (strcasecmp($name, 'Content-Type') === 0) {
                return trim($value);
            }
        }

        return null;
    }

    /** Whether the answer is out and stays open until someone closes it. */
    public function isOpen(int $status): bool
    {
        return $this->headersAt !== null && OpenEnded::is($status, $this->contentType);
    }

    /** Milliseconds from the start of the request until an answer that stays open began, and nothing for any other. */
    public function answeredMs(Step $request, string $method, int $status, int $endedAt): ?float
    {
        $end = $request->since($endedAt);
        $passed = static fn (?int $at) => $at === null ? null : max(0, min($request->since($at), $end));

        return OpenEnded::answeredMs(
            $method,
            $status,
            $this->contentType ?? self::contentType(),
            $passed($this->headersAt),
            $passed($this->firstPartAt),
            $end,
        );
    }
}
