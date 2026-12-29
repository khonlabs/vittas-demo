<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests;

use Vittas\Laravel\Tests\Support\Receiver;
use Vittas\Laravel\Tests\Support\Trace;

final class OctaneTest extends AppTestCase
{
    public function test_every_request_of_a_worker_is_a_trace_of_its_own(): void
    {
        $traces = self::answer('/api/health', '/api/closure/1', '/api/health');

        self::assertSame(
            ['GET /api/health', 'GET /api/closure/{id}', 'GET /api/health'],
            array_map(static fn (Trace $trace) => $trace->root()->name, $traces),
        );
        self::assertCount(3, array_unique(array_map(static fn (Trace $trace) => $trace->root()->traceId, $traces)));
        foreach ($traces as $trace) {
            self::assertNull($trace->find('boot the app'));
            self::assertNotNull($trace->find('Maintenance'));
        }
    }

    public function test_the_steps_do_not_pile_up_from_request_to_request(): void
    {
        self::post('/api/orders', ['number' => 'O-1']);
        $traces = self::answer('/api/orders/1', '/orders/1', '/api/orders/1', '/orders/1');

        self::assertSame(self::withoutWarmUp($traces[0]), self::withoutWarmUp($traces[2]));
        self::assertSame(1, substr_count($traces[3]->draw(), 'render orders.show'));
        self::assertSame(1, substr_count($traces[3]->draw(), 'middleware Maintenance'));
    }

    public function test_an_exception_is_on_its_own_request(): void
    {
        [$broken, $fine] = self::answer('/api/undefined', '/api/health');

        self::assertTrue($broken->root()->hasFailed);
        self::assertCount(1, $broken->exceptions());
        self::assertFalse($fine->root()->hasFailed);
        self::assertSame([], $fine->exceptions());
    }

    public function test_a_worker_that_connects_again_for_each_request_measures_each_query_once(): void
    {
        $traces = self::answer('/edge/reconnect', '/edge/reconnect', '/edge/reconnect');
        $queries = array_filter($traces[2]->spans, static fn ($span) => $span->name === 'SELECT orders');

        self::assertCount(4, $queries);
        self::assertSame([null], array_values(array_unique(array_map(static fn ($span) => $span->attribute('error.type'), $queries))));
    }

    public function test_a_request_that_ends_its_worker_is_sent_and_has_failed(): void
    {
        $worker = self::app()->octane('/edge/fatal');
        self::assertNotSame(0, $worker->wait());
        $root = Receiver::waitFor('the request', static fn () => array_values(array_filter(
            self::receiver()->spans(),
            static fn ($span) => $span->name === 'GET /edge/fatal',
        )))[0];

        self::assertTrue($root->hasFailed);
        self::assertSame(500, $root->attribute('http.response.status_code'));
    }

    /** Opening the connection and what is slow only once say nothing about the steps themselves. */
    private static function withoutWarmUp(Trace $trace): string
    {
        $names = ['Maintenance', 'SubstituteBindings', 'SELECT orders', 'AddTiming', 'RequireUser:clerk', 'OrderController@show'];

        return implode(', ', array_filter(array_column($trace->spans, 'name'), static fn ($name) => in_array($name, $names, true)));
    }

    /** @return list<Trace> */
    private static function answer(string ...$addresses): array
    {
        $known = array_column(self::receiver()->spans(), 'traceId');
        $worker = self::app()->octane(...$addresses);
        self::assertSame(0, $worker->wait(), $worker->log());
        $byTrace = [];
        foreach (self::receiver()->spans() as $span) {
            if (! in_array($span->traceId, $known, true)) {
                $byTrace[$span->traceId][] = $span;
            }
        }
        $traces = array_map(static fn (array $spans) => new Trace($spans), array_values($byTrace));
        usort($traces, static fn (Trace $one, Trace $other) => $one->root()->startedAt <=> $other->root()->startedAt);

        return $traces;
    }
}
