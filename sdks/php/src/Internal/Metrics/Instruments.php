<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Metrics;

use Closure;
use Vittas\Laravel\Internal\Core\Clock;
use Vittas\Laravel\Internal\Core\Entry;
use Vittas\Laravel\Internal\Core\Otlp;
use Vittas\Laravel\Internal\Core\Safely;

/**
 * Adds up what the app counts until it is sent. Every request of PHP starts from zero, so what is sent
 * is how much was added since the last time and never a total.
 *
 * @phpstan-type Exemplar array{timeUnixNano: string, asDouble: float, traceId: string, spanId: string}
 * @phpstan-type Point array{
 *     attributes: array<string, mixed>, sum: float, count: int, zeros: int, buckets: array<int, int>, exemplars: list<Exemplar>
 * }
 * @phpstan-type Metric array{unit: string, description: string, points: array<string, Point>}
 */
final class Instruments
{
    /** A bucket is 9% wide, which fits values of every size, so nobody has to choose buckets. */
    private const SCALE = 3;

    /** For each series and each time metrics are sent. People look for the request behind a high value, so the highest stay. */
    private const KEPT = 4;

    /** `AGGREGATION_TEMPORALITY_DELTA` of OTLP. */
    private const DELTA = 1;

    /** For each metric and each time it is sent. A value such as the ID of a user would otherwise fill the memory. */
    private const MAX_SERIES = 2_000;

    private const NOTHING = ['sum' => 0.0, 'count' => 0, 'zeros' => 0, 'buckets' => [], 'exemplars' => []];

    /** @var array<string, Metric> */
    private array $counters = [];

    /** @var array<string, Metric> */
    private array $histograms = [];

    /** @var array<string, Metric> */
    private array $gauges = [];

    /** @var array<string, array{string, string, Closure(): (int|float)}> */
    private array $readings = [];

    private int $since;

    public function __construct()
    {
        $this->since = Clock::now();
    }

    /** @param  array<string, mixed>  $attributes */
    public function count(string $name, string $unit, string $description, float $value, array $attributes): void
    {
        self::add($this->counters, $name, $unit, $description, $value, $attributes);
    }

    /** @param  array<string, mixed>  $attributes */
    public function record(string $name, string $unit, string $description, float $value, array $attributes = []): void
    {
        self::add($this->histograms, $name, $unit, $description, $value, $attributes);
    }

    /** @param  array<string, mixed>  $attributes */
    public function set(string $name, string $unit, string $description, float $value, array $attributes = []): void
    {
        if (is_finite($value)) {
            $this->gauges[$name] ??= ['unit' => $unit, 'description' => $description, 'points' => []];
            // Only the last value counts
            $this->gauges[$name]['points'][serialize($attributes)] =
                ['attributes' => $attributes, 'sum' => $value] + self::NOTHING;
        }
    }

    /** @param  Closure(): (int|float)  $read */
    public function whenMeasured(string $name, string $unit, string $description, Closure $read): void
    {
        $this->readings[$name] = [$unit, $description, $read];
    }

    public function readAll(): void
    {
        foreach ($this->readings as $name => [$unit, $description, $read]) {
            Safely::run(fn () => $this->set($name, $unit, $description, (float) $read()));
        }
    }

    /**
     * @param  array<string, Metric>  $metrics
     * @param  array<string, mixed>  $attributes
     */
    private static function add(
        array &$metrics,
        string $name,
        string $unit,
        string $description,
        float $value,
        array $attributes,
    ): void {
        // OpenTelemetry has no place for less than nothing in these two
        if (! is_finite($value) || $value < 0) {
            return;
        }
        $metrics[$name] ??= ['unit' => $unit, 'description' => $description, 'points' => []];
        $attributes = self::readable($attributes);
        $key = serialize($attributes);
        if (! isset($metrics[$name]['points'][$key]) && count($metrics[$name]['points']) >= self::MAX_SERIES) {
            // The name that OpenTelemetry gives to the rest, so the total stays right
            $attributes = ['otel.metric.overflow' => true];
            $key = serialize($attributes);
        }
        $point = &$metrics[$name]['points'][$key];
        $point ??= ['attributes' => $attributes] + self::NOTHING;
        $point['sum'] += $value;
        $point['count']++;
        if ($value > 0) {
            $bucket = (int) ceil(log($value, 2) * 2 ** self::SCALE) - 1;
            $point['buckets'][$bucket] = ($point['buckets'][$bucket] ?? 0) + 1;
        } else {
            $point['zeros']++;
        }
        $point['exemplars'] = self::withRequest($point['exemplars'], $value);
    }

    /**
     * An app can give anything, and two objects with the same value are the same series.
     *
     * @param  array<string, mixed>  $attributes
     * @return array<string, string|int|float|bool>
     */
    private static function readable(array $attributes): array
    {
        return array_map(static fn (mixed $value) => is_scalar($value) ? $value : Otlp::text($value), $attributes);
    }

    /**
     * @param  list<Exemplar>  $kept  the highest first
     * @return list<Exemplar>
     */
    private static function withRequest(array $kept, float $value): array
    {
        $step = Entry::current()?->now();
        $lowest = $kept[self::KEPT - 1]['asDouble'] ?? -INF;
        if ($step === null || $value <= $lowest) {
            return $kept;
        }
        $step->keep();
        $kept[] = [
            'timeUnixNano' => (string) Clock::now(),
            'asDouble' => $value,
            'traceId' => $step->entry->traceId,
            'spanId' => $step->id(),
        ];
        usort($kept, static fn (array $one, array $other) => $other['asDouble'] <=> $one['asDouble']);

        return array_slice($kept, 0, self::KEPT);
    }

    /**
     * Gives what was measured since the last time, as OTLP writes it in JSON.
     *
     * @return list<array<string, mixed>>
     */
    public function take(): array
    {
        $now = Clock::now();
        $common = ['startTimeUnixNano' => (string) $this->since, 'timeUnixNano' => (string) $now];
        $metrics = [
            ...self::write($this->counters, 'sum', ['aggregationTemporality' => self::DELTA, 'isMonotonic' => true],
                static fn (array $point) => $common + ['asDouble' => $point['sum'], 'exemplars' => $point['exemplars']]),
            ...self::write($this->histograms, 'exponentialHistogram', ['aggregationTemporality' => self::DELTA],
                static fn (array $point) => $common + [
                    'count' => (string) $point['count'],
                    'sum' => $point['sum'],
                    'scale' => self::SCALE,
                    'zeroCount' => (string) $point['zeros'],
                    'positive' => self::buckets($point['buckets']),
                    'exemplars' => $point['exemplars'],
                ]),
            ...self::write($this->gauges, 'gauge', [],
                static fn (array $point) => ['timeUnixNano' => (string) $now, 'asDouble' => $point['sum']]),
        ];
        $this->counters = $this->histograms = $this->gauges = [];
        $this->since = $now;

        return $metrics;
    }

    /**
     * @param  array<string, Metric>  $metrics
     * @param  array<string, mixed>  $data
     * @param  Closure(Point): array<string, mixed>  $write
     * @return list<array<string, mixed>>
     */
    private static function write(array $metrics, string $kind, array $data, Closure $write): array
    {
        $written = [];
        foreach ($metrics as $name => ['unit' => $unit, 'description' => $description, 'points' => $points]) {
            $data['dataPoints'] = array_map(
                static fn (array $point) => ['attributes' => Otlp::attributes($point['attributes'])] + $write($point),
                array_values($points),
            );
            $written[] = ['name' => $name, 'unit' => $unit, 'description' => $description, $kind => $data];
        }

        return $written;
    }

    /**
     * @param  array<int, int>  $counts
     * @return array{offset: int, bucketCounts: list<string>}
     */
    private static function buckets(array $counts): array
    {
        if ($counts === []) {
            return ['offset' => 0, 'bucketCounts' => []];
        }
        $first = min(array_keys($counts));
        $all = [];
        foreach (range($first, max(array_keys($counts))) as $bucket) {
            $all[] = (string) ($counts[$bucket] ?? 0);
        }

        return ['offset' => $first, 'bucketCounts' => $all];
    }
}
