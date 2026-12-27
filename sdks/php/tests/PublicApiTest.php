<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests;

use RuntimeException;
use Vittas\Laravel\Vittas;

final class PublicApiTest extends AppTestCase
{
    public function test_headers_carry_the_step_that_a_message_was_sent_from(): void
    {
        [$trace, $answer] = self::trace('GET', '/api/headers');
        $headers = json_decode($answer->body, true);
        $step = $trace->get('GET /api/headers');

        self::assertContains($headers['traceparent'], array_map(
            static fn ($span) => "00-{$step->traceId}-{$span->id}-01",
            $trace->spans,
        ));
        self::assertEqualsWithDelta(microtime(true) * 1000, (float) $headers['vittas-sent-at'], 60_000);
    }

    public function test_a_client_of_guzzle_that_the_app_makes_itself_can_be_measured(): void
    {
        [$trace, $answer] = self::trace('GET', '/api/guzzle?base='.self::receiver()->address);
        $call = $trace->get('GET '.str_replace('http://', '', self::receiver()->address).'/own');

        self::assertSame('Guzzle', $call->attribute('fw.native'));
        self::assertSame("00-{$call->traceId}-{$call->id}-01", json_decode($answer->body, true)['traceparent']);
    }

    public function test_everything_does_nothing_in_a_process_without_the_sdk(): void
    {
        self::assertSame(5, Vittas::trace('count', static fn () => 5));
        self::assertSame(6, Vittas::job('receipts', static fn () => 6, ['traceparent' => 'nonsense']));
        self::assertSame([], Vittas::headers());
        Vittas::recordError(new RuntimeException('Nobody listens'));
        Vittas::counter('orders')->add();
        Vittas::histogram('duration')->record(1);
        Vittas::gauge('waiting', static fn () => 1);
        Vittas::flush();
    }

    public function test_an_exception_passes_through_work_that_is_measured(): void
    {
        $this->expectExceptionMessage('As it was');

        Vittas::trace('count', static fn () => throw new RuntimeException('As it was'));
    }
}
