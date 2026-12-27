<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Tests;

use Vitthas\Laravel\Tests\Support\Trace;

final class CommandTest extends AppTestCase
{
    public function test_a_command_of_the_app_is_a_job_with_its_steps(): void
    {
        $trace = self::runCommand('orders:close');

        self::assertSame('job', $trace->root()->attribute('fw.layer'));
        self::assertSame('artisan command', $trace->root()->attribute('fw.native'));
        self::assertSame('orders:close', $trace->parentOf('SELECT orders')?->name);
        self::assertFalse($trace->root()->hasFailed);
    }

    public function test_a_command_that_throws_has_its_exception(): void
    {
        $trace = self::runCommand('orders:close', 'throw');

        self::assertTrue($trace->root()->hasFailed);
        self::assertSame(['orders:close'], array_column($trace->exceptions(), 'name'));
        self::assertSame('The books are locked', $trace->exceptions()[0]->exception['exception.message']);
    }

    public function test_a_command_that_ends_with_an_error_code_has_failed(): void
    {
        $trace = self::runCommand('orders:close', 'fail');

        self::assertTrue($trace->root()->hasFailed);
        self::assertSame([], $trace->exceptions());
    }

    public function test_a_command_in_the_file_of_routes_is_a_job_too(): void
    {
        self::assertSame('hello', self::runCommand('hello')->root()->name);
    }

    public function test_the_commands_of_laravel_and_those_that_do_not_exist_are_not_jobs(): void
    {
        $before = count(self::receiver()->spans());
        self::app()->artisan(['about']);
        self::app()->artisan(['nope']);

        self::assertCount($before, self::receiver()->spans());
    }

    public function test_every_part_of_the_schedule_is_a_job(): void
    {
        $schedule = self::app()->artisan(['schedule:run']);
        self::assertSame(0, $schedule->wait(), $schedule->log());

        self::assertFalse(self::receiver()->traceOf('clean up')->root()->hasFailed);
        self::assertSame('scheduled task', self::receiver()->traceOf('clean up')->root()->attribute('fw.native'));
        // Without the password among its arguments
        self::assertSame('job', self::receiver()->traceOf('true')->root()->attribute('fw.layer'));
        $failed = self::receiver()->traceOf('nightly report');
        self::assertTrue($failed->root()->hasFailed);
        self::assertSame('The report is empty', $failed->exceptions()[0]->exception['exception.message']);
    }

    public function test_a_command_in_the_schedule_is_a_single_job(): void
    {
        $count = static fn () => count(array_filter(
            self::receiver()->spans(),
            static fn ($span) => $span->name === 'orders:close',
        ));
        $before = $count();
        self::app()->artisan(['schedule:run']);

        self::assertSame($before + 1, $count());
    }

    public function test_a_message_that_a_command_handles_is_a_job_of_its_own(): void
    {
        $traceId = bin2hex(random_bytes(16));
        self::app()->artisan(['receipts:listen', "00-{$traceId}-00f067aa0ba902b7-01"]);
        $jobs = array_values(array_filter(
            self::receiver()->spans(),
            static fn ($span) => $span->traceId === $traceId && $span->attribute('fw.layer') === 'job',
        ));

        self::assertSame(['receipts', 'receipts'], array_column($jobs, 'name'));
        self::assertSame(['00f067aa0ba902b7', '00f067aa0ba902b7'], array_column($jobs, 'parentId'));
        self::assertNull(self::receiver()->traceOf('receipts:listen')->find('receipts'));
    }

    public function test_a_worker_that_a_command_starts_gives_each_job_its_own_trace(): void
    {
        $app = self::appWith([]);
        [$sent] = self::trace('GET', '/api/queue/fine', app: $app);
        $app->artisan(['receipts:work']);

        self::assertNotNull(self::receiver()->trace($sent->root()->traceId, 'SendReceipt')->find('SendReceipt'));
        self::assertNull(self::receiver()->traceOf('receipts:work')->find('SendReceipt'));
    }

    public function test_a_command_with_far_too_many_steps_sends_the_first_ones_and_ends_as_usual(): void
    {
        $command = self::app()->artisan(['sync:many', '5000']);
        self::assertSame(0, $command->wait(), $command->log());
        $trace = self::receiver()->traceOf('sync:many');

        self::assertGreaterThan(4_000, count($trace->spans), $command->log());
        self::assertLessThan(4_200, count($trace->spans));
        self::assertGreaterThan(4_000, count(array_filter($trace->spans, static fn ($span) => $span->name === 'SELECT orders')));
    }

    private static function runCommand(string ...$arguments): Trace
    {
        self::app()->artisan(array_values($arguments));

        return self::receiver()->traceOf($arguments[0]);
    }
}
