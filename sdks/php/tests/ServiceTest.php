<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Tests;

use Vitthas\Laravel\Tests\Support\App;

/** With the PHP extension `opentelemetry`. It is installed but not enabled, because the other tests run without it. */
final class ServiceTest extends AppTestCase
{
    private static ?App $app = null;

    protected function setUp(): void
    {
        if (! is_file(ini_get('extension_dir').'/opentelemetry.so')) {
            self::markTestSkipped('Needs the PHP extension opentelemetry');
        }
        self::$app ??= new App(self::receiver(), [], ['-d', 'extension=opentelemetry']);
    }

    public static function tearDownAfterClass(): void
    {
        self::$app = null;
    }

    public function test_the_methods_of_a_service_are_steps_without_a_line_of_code(): void
    {
        [$trace] = self::trace('POST', '/api/orders', ['Content-Type' => 'application/json'], '{"number":"S-1"}', self::$app);

        self::assertSame('OrderController@store', $trace->parentOf('OrderService.place')?->name);
        self::assertSame('OrderService.place', $trace->parentOf('place the order')?->name);
        self::assertSame('provider', $trace->get('OrderService.place')->attribute('fw.layer'));
        self::assertSame('App\Services', $trace->get('OrderService.place')->attribute('fw.module'));
    }

    public function test_an_exception_is_on_the_service_that_threw_it(): void
    {
        [$trace] = self::trace('POST', '/api/orders/1/pay', app: self::$app);

        self::assertSame(['OrderService.charge'], array_column($trace->exceptions(), 'name'));
        self::assertSame('LogicException', $trace->get('OrderController@pay')->attribute('error.type'));
    }

    public function test_middleware_models_and_controllers_are_not_measured_twice(): void
    {
        [$trace] = self::trace('GET', '/api/orders/1', ['X-User' => 'ann'], app: self::$app);

        self::assertStringNotContainsString('provider', $trace->draw());
    }
}
