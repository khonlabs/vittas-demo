<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Web;

/**
 * Answers that end when someone closes them, and not when the app is done. Their length says nothing about how long
 * the caller waited, so the span of such a request says when the answer began.
 *
 * The SDK of every language works it out like this, and proves it with the examples in `sdks/open-ended.json`.
 */
final class OpenEnded
{
    private const TYPES = [
        'text/event-stream',
        'application/x-ndjson',
        'application/ndjson',
        'application/jsonl',
        'application/jsonlines',
        'application/x-jsonlines',
        'application/json-seq',
        'application/stream+json',
        'multipart/x-mixed-replace',
    ];

    /** From here on the connection belongs to another protocol, such as a WebSocket. */
    private const SWITCHING_PROTOCOLS = 101;

    /** A subscription, on which nothing may happen for hours. Every other method asks for something. */
    private const SUBSCRIBES = ['GET', 'HEAD'];

    /** One that is only sent in parts, such as a page or a file, is not. */
    public static function is(?int $status, ?string $contentType): bool
    {
        return $status === self::SWITCHING_PROTOCOLS
            || (preg_match('~[\w.+-]+/[\w.+-]+~', $contentType ?? '', $found) === 1
                && in_array(strtolower($found[0]), self::TYPES, true));
    }

    /**
     * When the answer began, in milliseconds from the start of the request like the others.
     *
     * @param  float|null  $headers  when the headers left the app, and nothing when they never did
     * @param  float|null  $firstPart  the same for the first part of the body
     */
    public static function answeredMs(
        string $method,
        ?int $status,
        ?string $contentType,
        ?float $headers,
        ?float $firstPart,
        float $end,
    ): ?float {
        if (! self::is($status, $contentType)) {
            return null;
        }
        $isSubscription = $status === self::SWITCHING_PROTOCOLS || in_array($method, self::SUBSCRIBES, true);

        return ($isSubscription ? $headers : $firstPart) ?? $end;
    }
}
