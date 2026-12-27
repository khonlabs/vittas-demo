<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Tests;

final class MiddlewareTest extends AppTestCase
{
    public static function setUpBeforeClass(): void
    {
        self::post('/api/orders', ['number' => 'M-1']);
    }

    public function test_every_middleware_of_the_app_is_a_step(): void
    {
        [$trace] = self::trace('GET', '/api/orders/1', ['X-User' => 'ann']);

        self::assertStringContainsString("middleware Maintenance\n", $trace->draw());
        self::assertStringContainsString("guard RequireUser:clerk\n", $trace->draw());
        self::assertSame('auth middleware', $trace->get('RequireUser:clerk')->attribute('fw.native'));
        self::assertSame('App\Http\Middleware', $trace->get('AddTiming')->attribute('fw.module'));
    }

    public function test_what_a_middleware_does_with_the_answer_has_a_step_of_its_own(): void
    {
        [$trace] = self::trace('GET', '/api/orders/1', ['X-User' => 'ann']);

        self::assertLessThan(2, $trace->get('AddTiming')->duration);
        self::assertGreaterThan(1.9, $trace->get('AddTiming after next()')->duration);
    }

    public function test_the_models_of_a_route_are_read_in_a_step(): void
    {
        [$trace] = self::trace('GET', '/api/orders/1', ['X-User' => 'ann']);

        self::assertSame('SubstituteBindings', $trace->parentOf('SELECT orders')?->name);
        self::assertSame('pipe', $trace->get('SubstituteBindings')->attribute('fw.layer'));
    }

    public function test_a_middleware_that_answers_by_itself_is_the_last_step(): void
    {
        [$trace, $answer] = self::trace('GET', '/api/orders/1');

        self::assertSame(401, $answer->status);
        self::assertNotNull($trace->find('RequireUser:clerk'));
        self::assertNull($trace->find('OrderController@show'));
        self::assertFalse($trace->root()->hasFailed);
    }

    public function test_a_request_that_a_global_middleware_answers_still_has_its_route(): void
    {
        [$trace, $answer] = self::trace('GET', '/api/orders/12345', ['X-Closed' => '1']);

        self::assertSame(503, $answer->status);
        self::assertSame('GET /api/orders/{order}', $trace->root()->name);
        self::assertTrue($trace->root()->hasFailed);
    }

    public function test_a_middleware_that_throws_before_next_has_the_exception(): void
    {
        [$trace, $answer] = self::trace('GET', '/api/orders/1?fail=before');

        self::assertSame(500, $answer->status);
        self::assertSame(['AddTiming'], array_column($trace->exceptions(), 'name'));
    }

    public function test_a_middleware_that_throws_after_next_has_the_exception(): void
    {
        [$trace, $answer] = self::trace('GET', '/api/orders/1?fail=after', ['X-User' => 'ann']);

        self::assertSame(500, $answer->status);
        self::assertSame(['AddTiming after next()'], array_column($trace->exceptions(), 'name'));
        self::assertFalse($trace->get('OrderController@show')->hasFailed);
    }

    public function test_the_app_sees_the_middleware_that_it_has_itself(): void
    {
        [, $answer] = self::trace('GET', '/api/orders/1', ['X-User' => 'ann']);

        self::assertSame('SubstituteBindings,AddTiming,RequireUser:clerk', $answer->headers['x-middleware']);
    }
}
