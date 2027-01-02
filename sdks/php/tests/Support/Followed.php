<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests\Support;

/** What a caller saw of an answer that stays open, in milliseconds from its question. */
final class Followed
{
    public function __construct(
        public readonly ?float $headersAt,
        public readonly ?float $firstPartAt,
        public readonly float $endedAt,
    ) {}
}
