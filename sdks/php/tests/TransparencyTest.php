<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests;

use PHPUnit\Framework\Attributes\DataProvider;
use Vittas\Laravel\Tests\Support\Answer;
use Vittas\Laravel\Tests\Support\App;

/** The app gives the same answers as without the SDK. */
final class TransparencyTest extends AppTestCase
{
    private static ?App $plain = null;

    private static ?App $measured = null;

    public static function tearDownAfterClass(): void
    {
        self::$plain = self::$measured = null;
    }

    /** @return iterable<string, array{string, string, 2?: string}> */
    public static function requests(): iterable
    {
        yield 'a result' => ['GET', '/api/health'];
        yield 'an order' => ['POST', '/api/orders', '{"number":"T-1","items":[{"amount":1}]}'];
        yield 'an order that is taken' => ['POST', '/api/orders', '{"number":"T-1"}'];
        yield 'a model with middleware' => ['GET', '/api/orders/1'];
        yield 'a model that is not there' => ['GET', '/api/orders/77'];
        yield 'input that is wrong' => ['POST', '/api/orders', '{"items":[{"amount":"x"}]}'];
        yield 'an exception that the app handles' => ['POST', '/api/orders', '{"number":"sold-out"}'];
        yield 'an exception that nobody handles' => ['POST', '/api/orders/1/pay', '{}'];
        yield 'an exception before next' => ['GET', '/api/orders/1?fail=before'];
        yield 'an exception after next' => ['GET', '/api/orders/1?fail=after'];
        yield 'a page' => ['GET', '/orders/1'];
        yield 'a page that breaks' => ['GET', '/broken'];
        yield 'a page that does not exist' => ['GET', '/nope'];
        yield 'a method that is not allowed' => ['PUT', '/api/orders'];
        yield 'options' => ['OPTIONS', '/api/orders'];
        yield 'head' => ['HEAD', '/api/health'];
        yield 'a redirect' => ['GET', '/old'];
        yield 'a file' => ['GET', '/file'];
        yield 'a stream' => ['GET', '/stream'];
        yield 'an abort' => ['GET', '/api/abort/403'];
        yield 'an exit' => ['GET', '/api/exit'];
        yield 'too much memory' => ['GET', '/api/memory'];
        yield 'a caught query' => ['GET', '/api/query/caught'];
        yield 'a job of its own' => ['GET', '/api/sync'];
        yield 'jobs' => ['GET', '/api/queue-many'];
        yield 'graphql' => ['POST', '/graphql', '{"query":"{ order(id: 1) { number } }"}'];
        yield 'graphql that breaks' => ['POST', '/graphql', '{"query":"{ broken }"}'];
        yield 'metrics' => ['GET', '/api/metrics'];
        yield 'middleware that a listener adds to the route' => ['GET', '/edge/late'];
        yield 'an email with a listener' => ['GET', '/edge/mail'];
        yield 'a connection that is opened again' => ['GET', '/edge/reconnect'];
        yield 'a commit that fails' => ['GET', '/edge/commit'];
        yield 'work after a commit that fails' => ['GET', '/edge/after-commit'];
        yield 'a method that can not be one' => ['POST', '/edge/method?_method=a-b', '{}'];
        yield 'an exit with more after it' => ['GET', '/edge/exit'];
        yield 'numbers with odd values' => ['GET', '/edge/counter'];
        yield 'a request inside of a request' => ['GET', '/edge/nested'];
        yield 'a command inside of a request' => ['GET', '/edge/artisan'];
        yield 'an address that the app changes' => ['GET', '/edge/old-address'];
        yield 'a controller that turns everyone away' => ['GET', '/edge/closed'];
        yield 'a queue whose name is an enum' => ['GET', '/edge/enum-queue'];
        yield 'an error that php can not go on from' => ['GET', '/edge/fatal'];
    }

    #[DataProvider('requests')]
    public function test_an_answer_is_the_same_with_and_without_the_sdk(string $method, string $path, ?string $body = null): void
    {
        self::$plain ??= self::appWith(['IS_UNUSUAL' => '1', 'WITHOUT_SDK' => '1']);
        self::$measured ??= self::appWith(['IS_UNUSUAL' => '1']);
        $headers = ['X-User' => 'ann'] + ($body === null ? [] : ['Content-Type' => 'application/json', 'Accept' => 'application/json']);

        self::assertSame(
            self::read(self::$plain->send($method, $path, $headers, $body)),
            self::read(self::$measured->send($method, $path, $headers, $body)),
        );
    }

    public function test_middleware_that_is_added_late_does_its_work_after_the_answer_too(): void
    {
        $times = static function (App $app): int {
            $app->send('GET', '/api/health');
            $app->send('GET', '/api/health');

            return substr_count((string) file_get_contents("{$app->storage}/terminated"), 'yes');
        };

        // One for all requests and one for the group of the route, twice
        self::assertSame(4, $times(self::appWith(['IS_UNUSUAL' => '1', 'WITHOUT_SDK' => '1'])));
        self::assertSame(4, $times(self::appWith(['IS_UNUSUAL' => '1'])));
    }

    public function test_a_controller_that_can_not_be_made_is_tried_once(): void
    {
        $app = self::appWith([]);
        $app->send('GET', '/edge/closed');

        self::assertSame('once ', file_get_contents("{$app->storage}/opened"));
    }

    public function test_the_log_file_of_the_app_is_the_same(): void
    {
        $lines = static function (App $app): string {
            $app->send('GET', '/api/log');
            $app->send('GET', '/api/undefined');

            // The stack has the SDK in it, and only the first line says what happened
            return implode("\n", preg_grep('/^\[/', preg_replace('/^\[[^]]+\]/', '[]', file("{$app->storage}/logs/laravel.log"))));
        };

        self::assertSame($lines(self::appWith(['WITHOUT_SDK' => '1'])), $lines(self::appWith([])));
    }

    /** @return array<string, mixed> */
    private static function read(Answer $answer): array
    {
        $headers = $answer->headers;
        unset($headers['date'], $headers['host'], $headers['set-cookie'], $headers['last-modified']);

        return ['status' => $answer->status, 'headers' => $headers, 'body' => $answer->body];
    }
}
