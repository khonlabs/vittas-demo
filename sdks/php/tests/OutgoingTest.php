<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests;

use PHPUnit\Framework\Attributes\TestWith;

final class OutgoingTest extends AppTestCase
{
    public function test_a_call_to_another_service_is_a_step_and_carries_the_trace(): void
    {
        [$trace, $answer] = self::trace('GET', '/api/http/ok?base='.self::receiver()->address);
        $call = $trace->get('GET '.self::host().'/users/:id');

        self::assertSame(3, $call->kind);
        self::assertSame(200, $call->attribute('http.response.status_code'));
        self::assertSame(
            "00-{$call->traceId}-{$call->id}-01",
            json_decode($answer->body, true)['traceparent'],
        );
        self::assertStringNotContainsString('token', (string) json_encode($trace->spans));
    }

    /** Otherwise an app that keeps 1% of its traces keeps all of those that come through this one. */
    #[TestWith(['00', '00'])]
    #[TestWith(['01', '01'])]
    #[TestWith(['02', '00'])]
    #[TestWith(['03', '01'])]
    public function test_whoever_started_the_trace_decides_whether_others_keep_it(string $came, string $goes): void
    {
        [$trace, $answer] = self::trace('GET', '/api/http/ok?base='.self::receiver()->address, flags: $came);
        $call = $trace->get('GET '.self::host().'/users/:id');

        self::assertSame("00-{$call->traceId}-{$call->id}-{$goes}", json_decode($answer->body, true)['traceparent']);
        self::assertSame('00f067aa0ba902b7', $trace->root()->parentId);
    }

    /** What came in says the opposite each time. */
    #[TestWith([0, '01', '00'])]
    #[TestWith([1, '00', '01'])]
    public function test_the_opentelemetry_of_the_app_decides_first(int $keeps, string $came, string $goes): void
    {
        [$trace, $answer] = self::trace('GET', "/edge/own-opentelemetry/{$keeps}/call?base=".self::receiver()->address, flags: $came);
        $call = $trace->get('GET '.self::host().'/own');

        // Only the decision is taken from it, and the trace stays the one that Vittas knows
        self::assertSame("00-{$call->traceId}-{$call->id}-{$goes}", $answer->body);
    }

    public function test_a_trace_that_starts_here_is_one_to_keep(): void
    {
        $answer = self::app()->send('GET', '/api/http/ok?base='.self::receiver()->address);

        self::assertStringEndsWith('-01', json_decode($answer->body, true)['traceparent']);
    }

    public function test_calls_that_run_at_the_same_time_are_next_to_each_other(): void
    {
        [$trace] = self::trace('GET', '/api/http/pool?base='.self::receiver()->address);

        self::assertSame(
            $trace->get('GET '.self::host().'/a')->parentId,
            $trace->get('GET '.self::host().'/b')->parentId,
        );
    }

    public function test_a_call_that_the_other_service_fails_has_failed_without_an_exception(): void
    {
        [$trace, $answer] = self::trace('GET', '/api/http/error?base='.self::receiver()->address);

        self::assertSame('503', $answer->body);
        self::assertTrue($trace->get('GET '.self::host().'/status/:id')->hasFailed);
        self::assertSame([], $trace->exceptions());
    }

    public function test_the_body_of_an_answer_is_not_in_the_exception(): void
    {
        [$trace] = self::trace('GET', '/api/http/throw?base='.self::receiver()->address);

        self::assertSame(
            'HTTP request returned status code 404',
            $trace->exceptions()[0]->exception['exception.message'],
        );
    }

    public function test_a_service_that_can_not_be_reached_is_an_error_of_the_call(): void
    {
        [$trace] = self::trace('GET', '/api/http/down');

        self::assertSame(['GET 127.0.0.1:9/'], array_column($trace->exceptions(), 'name'));
        self::assertStringContainsString('cURL error 7', $trace->exceptions()[0]->exception['exception.message']);
    }

    public function test_an_email_is_a_step_without_its_addresses(): void
    {
        [$trace] = self::trace('GET', '/api/sync');

        self::assertSame('SendReceipt', $trace->parentOf('send Receipt')?->name);
        self::assertSame('external', $trace->get('send Receipt')->attribute('fw.layer'));
        self::assertStringNotContainsString('me@example.com', (string) json_encode($trace->spans));
    }

    public function test_an_email_that_the_app_keeps_in_its_database_while_it_is_sent_has_not_failed(): void
    {
        $app = self::appWith(['IS_UNUSUAL' => '1']);
        [$trace] = self::trace('GET', '/edge/mail', app: $app);

        self::assertNull($trace->get('send Receipt')->attribute('error.type'));
        self::assertNull($trace->get('SELECT orders')->attribute('error.type'));
    }

    public function test_the_trace_of_another_tracer_of_the_app_is_left_alone(): void
    {
        [$trace, $answer] = self::trace('GET', '/edge/traceparent?base='.self::receiver()->address);

        self::assertSame('00-11111111111111111111111111111111-2222222222222222-01', $answer->body);
        self::assertNotNull($trace->find('GET '.self::host().'/own'));
    }

    public function test_an_email_that_the_app_stops_was_not_sent(): void
    {
        [$trace] = self::trace('GET', '/edge/mail-stopped');

        self::assertNull($trace->find('send mail'));
    }

    public function test_an_email_whose_error_the_app_catches_has_failed(): void
    {
        [$trace] = self::trace('GET', '/edge/mail-down');

        self::assertTrue($trace->get('send mail')->hasFailed);
    }

    private static function host(): string
    {
        return str_replace('http://', '', self::receiver()->address);
    }
}
