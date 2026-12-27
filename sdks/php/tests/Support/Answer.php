<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Tests\Support;

/** What a caller of the app gets. */
final class Answer
{
    /** @param  array<string, string>  $headers */
    public function __construct(
        public readonly int $status,
        public readonly array $headers,
        public readonly string $body,
    ) {}
}
