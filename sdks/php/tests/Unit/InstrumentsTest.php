<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests\Unit;

use PHPUnit\Framework\TestCase;
use Vittas\Laravel\Internal\Metrics\Instruments;
use Vittas\Laravel\Tests\Support\Span;

final class InstrumentsTest extends TestCase
{
    public function test_a_number_that_is_split_by_too_many_values_keeps_its_total(): void
    {
        $instruments = new Instruments;
        foreach (range(1, 5_000) as $user) {
            $instruments->count('orders', '', '', 1, ['user' => $user]);
        }
        $points = $instruments->take()[0]['sum']['dataPoints'];
        $last = $points[count($points) - 1];

        self::assertCount(2_001, $points);
        self::assertEquals(5_000, array_sum(array_column($points, 'asDouble')));
        self::assertSame(['otel.metric.overflow' => true], Span::read($last['attributes']));
    }

    public function test_a_number_below_zero_is_no_amount(): void
    {
        $instruments = new Instruments;
        $instruments->count('orders', '', '', -3, []);
        $instruments->record('duration', '', '', -3);

        self::assertSame([], $instruments->take());
    }
}
