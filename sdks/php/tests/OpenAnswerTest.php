<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests;

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\TestWith;
use Vittas\Laravel\Tests\Support\Followed;
use Vittas\Laravel\Tests\Support\Trace;

/** Compares the span of an answer that stays open with what a caller saw who stayed connected. */
final class OpenAnswerTest extends AppTestCase
{
    /** In milliseconds. The app takes 300 for each part. */
    private const TOLERANCE = 150;

    public function test_a_subscription_began_when_its_headers_went_out_and_lasts_until_its_end(): void
    {
        [$trace, $caller] = self::follow('GET', '/open/events');

        self::assertSame(200, $trace->root()->attribute('http.response.status_code'));
        self::assertNear($caller->headersAt, $trace->root()->attribute('fw.answered_ms'));
        self::assertNear($caller->endedAt, $trace->root()->duration);
    }

    public function test_the_headers_of_a_subscription_are_its_answer_to_head(): void
    {
        [$trace, $caller] = self::follow('HEAD', '/open/events');

        self::assertNear($caller->headersAt, $trace->root()->attribute('fw.answered_ms'));
    }

    #[DataProvider('calls')]
    public function test_any_other_answer_began_with_its_first_part(string $method, string $path): void
    {
        [$trace, $caller] = self::follow($method, $path);

        self::assertNear($caller->firstPartAt, $trace->root()->attribute('fw.answered_ms'));
        self::assertNear($caller->endedAt, $trace->root()->duration);
        self::assertGreaterThan($trace->root()->attribute('fw.answered_ms') + self::TOLERANCE, $trace->root()->duration);
    }

    /** @return iterable<string, array{string, string}> */
    public static function calls(): iterable
    {
        yield 'events' => ['POST', '/open/tools'];
        yield 'lines of JSON' => ['POST', '/open/words'];
        yield 'an event stream of Laravel, which PHP keeps back until the first event' => ['GET', '/open/framework'];
        yield 'an app that writes without Laravel' => ['GET', '/open/without-laravel'];
    }

    public function test_an_answer_without_any_part_began_at_its_end(): void
    {
        [$trace] = self::follow('POST', '/open/nothing');

        self::assertSame($trace->root()->duration, $trace->root()->attribute('fw.answered_ms'));
    }

    public function test_what_the_app_does_for_a_later_part_belongs_to_the_request(): void
    {
        [$trace] = self::follow('POST', '/open/tools');
        $line = self::receiver()->waitFor('the line', static fn () => array_filter(
            self::receiver()->lines(),
            static fn (array $line) => ($line['line']['traceId'] ?? null) === $trace->root()->traceId,
        ));

        self::assertSame(['looked up the second part'], array_column(array_column(array_column($line, 'line'), 'body'), 'stringValue'));
    }

    public function test_a_caller_that_leaves_a_subscription_ends_it_and_that_is_no_failure(): void
    {
        [$trace, $caller] = self::follow('GET', '/open/endless', leaveAfter: 400);
        $root = $trace->root();

        self::assertFalse($root->hasFailed);
        self::assertSame(200, $root->attribute('http.response.status_code'));
        self::assertNear($caller->headersAt, $root->attribute('fw.answered_ms'));
        self::assertNear($caller->endedAt, $root->duration);
    }

    public function test_a_stream_that_breaks_still_says_when_it_began(): void
    {
        [$trace] = self::follow('GET', '/open/broken');

        self::assertNotNull($trace->root()->attribute('fw.answered_ms'));
        self::assertCount(1, $trace->exceptions());
    }

    #[TestWith(['GET', '/open/order'])]
    #[TestWith(['POST', '/open/order'])]
    #[TestWith(['GET', '/open/export'])]
    public function test_nothing_says_when_an_ordinary_answer_began(string $method, string $path): void
    {
        [$trace] = self::follow($method, $path);

        self::assertSame(200, $trace->root()->attribute('http.response.status_code'));
        self::assertNull($trace->root()->attribute('fw.answered_ms'));
    }

    /** @return array{Trace, Followed} */
    private static function follow(string $method, string $path, ?int $leaveAfter = null): array
    {
        $traceId = bin2hex(random_bytes(16));
        $caller = self::app()->follow($method, $path, ['traceparent' => "00-{$traceId}-00f067aa0ba902b7-01"], $leaveAfter);

        return [self::receiver()->trace($traceId), $caller];
    }

    private static function assertNear(?float $expected, mixed $actual): void
    {
        self::assertNotNull($expected);
        self::assertEqualsWithDelta($expected, $actual, self::TOLERANCE);
    }
}
