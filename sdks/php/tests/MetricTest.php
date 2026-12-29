<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests;

use Vittas\Laravel\Tests\Support\App;
use Vittas\Laravel\Tests\Support\Receiver;
use Vittas\Laravel\Tests\Support\Span;

final class MetricTest extends AppTestCase
{
    public function test_what_the_app_counts_leads_to_the_request(): void
    {
        [$trace] = self::trace('GET', '/api/metrics');
        $counter = self::metric('orders.created');
        $point = $counter['sum']['dataPoints'][0];

        self::assertSame('{order}', $counter['unit']);
        self::assertTrue($counter['sum']['isMonotonic']);
        self::assertSame(1, $counter['sum']['aggregationTemporality']);
        self::assertEquals(2, $point['asDouble']);
        self::assertSame(['plan' => 'pro'], Span::read($point['attributes']));
        self::assertSame($trace->root()->traceId, $point['exemplars'][0]['traceId']);
        self::assertContains($point['exemplars'][0]['spanId'], array_column($trace->spans, 'id'));
        self::assertGreaterThan(0, (int) $point['exemplars'][0]['timeUnixNano']);
    }

    public function test_a_histogram_puts_each_value_into_a_bucket(): void
    {
        self::trace('GET', '/api/metrics');
        $point = self::metric('email.duration')['exponentialHistogram']['dataPoints'][0];

        self::assertSame('2', $point['count']);
        self::assertEquals(96, $point['sum']);
        self::assertSame(2, array_sum(array_map(intval(...), $point['positive']['bucketCounts'])));
        // The lower end of the first bucket and the upper end of the last one
        $base = 2 ** (2 ** -$point['scale']);
        $first = $point['positive']['offset'];
        self::assertLessThan(12, $base ** $first);
        self::assertGreaterThanOrEqual(84, $base ** ($first + count($point['positive']['bucketCounts'])));
    }

    public function test_the_highest_values_lead_to_their_request(): void
    {
        self::trace('GET', '/api/metrics');
        $point = self::metric('page.duration')['exponentialHistogram']['dataPoints'][0];

        self::assertSame('6', $point['count']);
        self::assertEquals([90, 70, 60, 40], array_column($point['exemplars'], 'asDouble'));
    }

    public function test_a_value_that_goes_up_and_down_is_read_when_it_is_time(): void
    {
        self::trace('GET', '/api/health');

        self::assertEquals(7, self::metric('orders.waiting')['gauge']['dataPoints'][0]['asDouble']);
    }

    public function test_the_process_is_measured_every_30_seconds_and_not_with_every_request(): void
    {
        $receiver = new Receiver;
        $app = new App($receiver);
        $app->send('GET', '/api/health');
        $app->send('GET', '/api/health');
        Receiver::waitFor('two traces', static fn () => count($receiver->requests('traces')) === 2);

        self::assertCount(1, $receiver->requests('metrics'));
        self::assertGreaterThan(5_000_000, $receiver->metrics()['process.memory.usage']['gauge']['dataPoints'][0]['asDouble']);

        [$file] = glob("{$app->storage}/framework/cache/vittas-*-process.json") ?: [''];
        $state = json_decode((string) file_get_contents($file), true);
        $state['at'] -= 31;
        file_put_contents($file, json_encode($state));
        $app->send('GET', '/api/health');
        $share = Receiver::waitFor('the processor', static fn () => $receiver->metrics()['process.cpu.utilization'] ?? null);

        self::assertGreaterThanOrEqual(0, $share['gauge']['dataPoints'][0]['asDouble']);
        self::assertLessThan(1, $share['gauge']['dataPoints'][0]['asDouble']);
    }

    public function test_traces_logs_and_metrics_name_the_same_instance(): void
    {
        $receiver = new Receiver;
        $app = new App($receiver);
        $app->send('GET', '/api/log');
        Receiver::waitFor('all three', static fn () => $receiver->metrics() !== [] && $receiver->lines() !== [] && $receiver->spans() !== []);
        $instanceOf = static fn (string $signal, string $part) => Span::read(
            $receiver->requests($signal)[0]['body'][$part][0]['resource']['attributes'],
        )['service.instance.id'];

        self::assertSame($instanceOf('traces', 'resourceSpans'), $instanceOf('metrics', 'resourceMetrics'));
        self::assertSame($instanceOf('traces', 'resourceSpans'), $instanceOf('logs', 'resourceLogs'));
    }

    public function test_a_value_that_can_not_be_text_costs_neither_the_trace_nor_the_number(): void
    {
        self::trace('GET', '/edge/counter');

        self::assertSame(
            ['plan' => 'free', 'tags' => '["a"]', 'who' => '{}', 'none' => 'null'],
            Span::read(self::metric('odd')['sum']['dataPoints'][0]['attributes']),
        );
    }

    /** @return array<string, mixed> */
    private static function metric(string $name): array
    {
        return Receiver::waitFor("the metric {$name}", static fn () => self::receiver()->metrics()[$name] ?? null);
    }
}
