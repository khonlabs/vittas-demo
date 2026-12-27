<?php

declare(strict_types=1);

namespace Vitthas\Laravel;

use Vitthas\Laravel\Internal\Core\Safely;
use Vitthas\Laravel\Internal\Send\Sdk;

/** Counts something that happens in the app. */
final class Counter
{
    /** @internal */
    public function __construct(
        private readonly string $name,
        private readonly string $unit,
        private readonly string $description,
    ) {}

    /** @param  array<string, string|int|float|bool>  $attributes  each value gets a line of its own in the chart */
    public function add(int|float $value = 1, array $attributes = []): void
    {
        Safely::run(fn () => Sdk::running()?->instruments
            ->count($this->name, $this->unit, $this->description, (float) $value, $attributes));
    }
}
