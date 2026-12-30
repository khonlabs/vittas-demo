<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests;

final class DatabaseTest extends AppTestCase
{
    public function test_a_query_is_a_step_without_the_values_in_it(): void
    {
        [$trace] = self::trace('GET', '/api/query/values');
        $query = $trace->get('SELECT orders');

        self::assertSame('select * from orders where number = ? and amount > ?', $query->attribute('db.query.text'));
        self::assertSame('sqlite', $query->attribute('db.system.name'));
        self::assertSame('database.sqlite', $query->attribute('db.namespace'));
        self::assertSame(3, $query->kind);
        self::assertStringNotContainsString('secret-value', (string) json_encode($trace->spans));
    }

    public function test_opening_a_connection_is_not_a_part_of_the_first_query(): void
    {
        [$trace] = self::trace('GET', '/api/query/values');
        $connect = $trace->get('connect');
        $query = $trace->get('SELECT orders');

        self::assertSame($connect->parentId, $query->parentId);
        self::assertGreaterThanOrEqual($connect->startedAt + $connect->duration, $query->startedAt);
    }

    public function test_a_query_that_fails_has_what_the_database_said(): void
    {
        [$trace] = self::trace('GET', '/api/query/broken');

        self::assertSame(['SELECT nowhere'], array_column($trace->exceptions(), 'name'));
        self::assertSame(
            'SQLSTATE[HY000]: General error: 1 no such table: nowhere',
            $trace->exceptions()[0]->exception['exception.message'],
        );
    }

    public function test_a_query_that_fails_for_its_data_goes_by_the_code_of_the_database(): void
    {
        [$trace] = self::trace('GET', '/api/query/taken');

        self::assertSame('23000', $trace->get('INSERT orders')->attribute('error.type'));
        self::assertStringNotContainsString('me@example.com', (string) json_encode($trace->spans));
    }

    public function test_a_query_whose_exception_the_app_catches_does_not_hold_the_next_ones(): void
    {
        [$trace, $answer] = self::trace('GET', '/api/query/caught');

        self::assertSame(200, $answer->status);
        self::assertSame('PDOException', $trace->get('SELECT nowhere')->attribute('error.type'));
        self::assertSame($trace->get('SELECT nowhere')->parentId, $trace->get('SELECT orders')->parentId);
        self::assertNull($trace->get('SELECT orders')->attribute('error.type'));
    }

    public function test_a_database_that_can_not_be_reached_says_which_server_it_was(): void
    {
        $app = self::appWith(['DB_HOST' => '127.0.0.1', 'DB_PORT' => '9']);
        [$trace] = self::trace('GET', '/api/query/unreachable', app: $app);

        self::assertSame('connect', $trace->exceptions()[0]->name);
        self::assertSame(
            'SQLSTATE[HY000] [2002] Connection refused: 127.0.0.1:9',
            $trace->exceptions()[0]->exception['exception.message'],
        );
        self::assertSame(9, $trace->exceptions()[0]->attribute('server.port'));
    }

    public function test_connecting_again_does_not_measure_the_next_queries_twice(): void
    {
        [$trace] = self::trace('GET', '/edge/reconnect');
        $queries = array_values(array_filter($trace->spans, static fn ($span) => $span->name === 'SELECT orders'));

        self::assertCount(4, $queries);
        self::assertSame([null, null, null, null], array_map(static fn ($span) => $span->attribute('error.type'), $queries));
    }

    public function test_a_transaction_that_the_database_refuses_at_its_end_is_an_error_of_the_commit(): void
    {
        [$trace] = self::trace('GET', '/edge/commit');

        self::assertSame(['COMMIT'], array_column($trace->exceptions(), 'name'));
        self::assertSame('23000', $trace->get('COMMIT')->attribute('error.type'));
    }

    public function test_what_waited_for_a_transaction_is_not_a_part_of_its_commit(): void
    {
        [$trace] = self::trace('GET', '/edge/after-commit');
        $commit = $trace->get('COMMIT');
        $after = $trace->get('SELECT orders');

        self::assertFalse($commit->hasFailed);
        self::assertGreaterThanOrEqual(20, $after->startedAt - $commit->startedAt - $commit->duration);
        self::assertSame(['The email of the order was not sent'], array_map(
            static fn ($span) => $span->exception['exception.message'],
            $trace->exceptions(),
        ));
    }

    public function test_a_query_that_the_app_puts_in_front_of_another_is_a_step_of_its_own(): void
    {
        [$trace] = self::trace('GET', '/edge/query-in-front');
        $queries = array_values(array_filter($trace->spans, static fn ($span) => $span->attribute('fw.layer') === 'db' && $span->name !== 'connect'));

        self::assertCount(2, $queries);
        self::assertSame([false, false], array_column($queries, 'hasFailed'));
    }

    public function test_a_query_whose_error_the_app_catches_has_failed_and_ends_when_something_else_starts(): void
    {
        [$trace] = self::trace('GET', '/edge/other-database');
        $failed = $trace->get('SELECT nowhere');
        $connect = array_values(array_filter($trace->spans, static fn ($span) => $span->name === 'connect'))[1];

        self::assertTrue($failed->hasFailed);
        self::assertLessThanOrEqual($connect->startedAt, $failed->startedAt + $failed->duration);
    }

    public function test_queries_that_laravel_only_collects_have_not_run(): void
    {
        [$trace] = self::trace('GET', '/edge/pretend');

        self::assertNull($trace->find('DELETE orders'));
    }

    public function test_a_query_that_another_package_changes_on_its_way_is_one_step(): void
    {
        [$trace] = self::trace('GET', '/edge/query-with-comment');
        $queries = array_filter($trace->spans, static fn ($span) => $span->name === 'SELECT orders');

        self::assertCount(1, $queries);
        self::assertFalse($trace->get('SELECT orders')->hasFailed);
    }

    public function test_a_query_that_laravel_says_nothing_about_is_left_out_and_not_shown_as_failed(): void
    {
        [$trace] = self::trace('GET', '/edge/query-without-events');

        self::assertNull($trace->find('SELECT orders'));
    }

    public function test_a_caught_query_can_be_what_the_caller_did_wrong(): void
    {
        [$trace] = self::trace('GET', '/edge/taken');

        self::assertSame(422, $trace->root()->attribute('http.response.status_code'));
        self::assertSame([], array_filter($trace->spans, static fn ($span) => $span->hasFailed));
    }
}
