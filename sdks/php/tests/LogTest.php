<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests;

final class LogTest extends AppTestCase
{
    public function test_a_line_of_the_log_belongs_to_the_step_that_wrote_it(): void
    {
        [$trace] = self::trace('GET', '/api/log');
        $lines = self::linesOf($trace->root()->traceId);

        self::assertCount(1, $lines);
        self::assertSame($trace->get('GET /api/log')->traceId, $lines[0]['line']['traceId']);
        self::assertContains($lines[0]['line']['spanId'], array_column($trace->spans, 'id'));
        self::assertSame('info', $lines[0]['line']['severityText']);
        self::assertSame(9, $lines[0]['line']['severityNumber']);
    }

    public function test_secrets_in_a_line_are_hidden(): void
    {
        [$trace] = self::trace('GET', '/api/log');
        [$line] = self::linesOf($trace->root()->traceId);

        self::assertSame('Paid with password=[Redacted]', $line['line']['body']['stringValue']);
        self::assertSame(
            ['order' => 5, 'apiKey' => '[Redacted]', 'user' => '{"name":"Ann"}'],
            $line['attributes'],
        );
    }

    public function test_an_exception_in_the_log_has_its_stack(): void
    {
        [$trace] = self::trace('GET', '/api/undefined');
        [$line] = self::linesOf($trace->root()->traceId);

        self::assertSame('error', $line['line']['severityText']);
        self::assertSame('Error', $line['attributes']['exception.type']);
        self::assertStringContainsString("Stack trace:\n#0", $line['attributes']['exception.stacktrace']);
    }

    public function test_the_values_of_a_query_that_failed_are_not_in_the_log(): void
    {
        [$trace] = self::trace('GET', '/api/query/taken');
        [$line] = self::linesOf($trace->root()->traceId);

        self::assertStringContainsString('UNIQUE constraint failed', $line['line']['body']['stringValue']);
        self::assertStringNotContainsString('me@example.com', (string) json_encode($line));
    }

    public function test_the_body_of_an_answer_that_was_not_accepted_is_not_in_the_log(): void
    {
        [$trace] = self::trace('GET', '/api/http/throw?base='.self::receiver()->address);
        [$line] = self::linesOf($trace->root()->traceId);

        self::assertSame('HTTP request returned status code 404', $line['line']['body']['stringValue']);
        self::assertStringNotContainsString('the body of the answer', (string) json_encode($line));
    }

    public function test_an_app_can_keep_its_log_to_itself(): void
    {
        $app = self::appWith(['OTEL_LOGS_EXPORTER' => 'none', 'OTEL_METRICS_EXPORTER' => 'none']);
        [$trace] = self::trace('GET', '/api/log', app: $app);

        self::assertSame([], self::linesOf($trace->root()->traceId));
    }

    public function test_a_request_that_writes_thousands_of_lines_sends_them_and_takes_little_memory(): void
    {
        [$trace, $answer] = self::trace('GET', '/edge/lines/3000');

        // The text alone is 12 MB
        self::assertLessThan(3_000_000, (int) $answer->body);
        self::assertCount(3_000, self::linesOf($trace->root()->traceId));
    }

    public function test_long_lines_and_queries_all_arrive_in_requests_that_vittas_takes(): void
    {
        [$trace, $answer] = self::trace('GET', '/edge/large/1000');
        $lines = self::linesOf($trace->root()->traceId);

        self::assertLessThan(4_000_000, (int) $answer->body);
        self::assertCount(1_000, $lines);
        self::assertCount(1_000, array_filter($trace->spans, static fn ($span) => $span->attribute('db.query.text') !== null));
        $sizes = array_column([...self::receiver()->requests('logs'), ...self::receiver()->requests('traces')], 'size');
        self::assertLessThan(4 * 1024 * 1024, max($sizes));
        // What is logged next to a line has a limit together
        self::assertSame(['number', 'answer', 'page'], array_keys($lines[0]['attributes']));
        self::assertLessThan(16_384, strlen(implode('', $lines[0]['attributes'])));
    }

    public function test_a_large_report_next_to_a_line_takes_no_more_memory_than_a_small_one(): void
    {
        [$small, $ofSmall] = self::trace('GET', '/edge/rows/1000');
        [$large, $ofLarge] = self::trace('GET', '/edge/rows/100000');
        [[$first], [$second]] = [self::linesOf($small->root()->traceId), self::linesOf($large->root()->traceId)];

        self::assertStringStartsWith('[{"id":1,"name":"Customer 1"},{"id":2,', $first['attributes']['rows']);
        self::assertSame($first['attributes'], $second['attributes']);
        self::assertLessThan(500_000, (int) $ofLarge->body - (int) $ofSmall->body);
    }

    public function test_the_query_that_laravel_puts_into_an_exception_is_not_in_the_log(): void
    {
        [$trace] = self::trace('GET', '/edge/logged-query');
        $lines = self::linesOf($trace->root()->traceId);

        self::assertCount(3, $lines);
        self::assertStringContainsString('no such table: nowhere', (string) json_encode($lines[2]));
        self::assertStringNotContainsString('ann@example.com', (string) json_encode($lines));
    }

    public function test_a_line_about_an_error_has_no_values_and_no_emails_in_it_and_other_lines_stay(): void
    {
        [$trace] = self::trace('GET', '/edge/logged-emails');
        [$failed, $sent] = self::linesOf($trace->root()->traceId);

        self::assertSame("No mail to ?: Duplicate entry '?' for key 'name'", $failed['line']['body']['stringValue']);
        self::assertSame(['to' => '?'], $failed['attributes']);
        self::assertSame('Mail to ann@example.com', $sent['line']['body']['stringValue']);
        self::assertSame(['to' => 'ann@example.com'], $sent['attributes']);
    }

    /** @return list<array{logger: string, line: array<string, mixed>, attributes: array<string, mixed>}> */
    private static function linesOf(string $traceId): array
    {
        // Sent together with the trace, which has arrived
        usleep(100_000);

        return array_values(array_filter(
            self::receiver()->lines(),
            static fn (array $line) => ($line['line']['traceId'] ?? null) === $traceId,
        ));
    }
}
