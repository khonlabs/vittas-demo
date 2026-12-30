<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests;

use PHPUnit\Framework\Attributes\RequiresPhpExtension;
use Vittas\Laravel\Tests\Support\Trace;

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

    public function test_a_command_whose_calls_keep_failing_tells_about_them_and_does_not_grow(): void
    {
        $command = self::app()->artisan(['sync:failing', '2000']);
        self::assertSame(0, $command->wait(), $command->log());
        preg_match_all('/Holds (\d+)/', $command->log(), $held);
        $calls = array_filter(self::receiver()->traceOf('sync:failing')->spans, static fn ($span) => $span->hasFailed);

        // A failure that stays takes 10 KB, so a thousand of them would take 10 MB. Laravel and what is on its way take up to 2.
        self::assertLessThan(5_000_000, $held[1][1] - $held[1][0]);
        self::assertCount(2_000, $calls);
    }

    #[RequiresPhpExtension('pcntl')]
    public function test_copies_of_a_process_send_only_their_own_work(): void
    {
        $trace = self::runCommand('sync:forks');
        $names = array_count_values(array_column(self::receiver()->spans(), 'name'));
        $lines = array_filter(self::receiver()->lines(), static fn (array $line) => str_starts_with($line['line']['body']['stringValue'], 'Part '));
        $counts = array_filter(self::receiver()->requests('metrics'), static fn (array $request) => str_contains((string) json_encode($request), 'forks.started'));

        self::assertSame(1, $names['sync:forks']);
        self::assertCount(1, array_filter($trace->spans, static fn ($span) => $span->name === 'SELECT orders'));
        self::assertSame(2, $names['part']);
        self::assertNotNull(self::receiver()->traceOf('part')->find('SELECT orders'));
        self::assertCount(2, $lines);
        self::assertCount(1, $counts);
    }

    public function test_only_the_command_that_runs_is_made(): void
    {
        $app = self::appWith([]);
        self::assertFileDoesNotExist("{$app->storage}/made");
        $app->artisan(['orders:close']);

        self::assertFileDoesNotExist("{$app->storage}/made");
    }

    public function test_a_command_that_octane_or_its_app_starts_is_a_job_too(): void
    {
        $app = self::appWith([]);
        $before = count(array_filter(self::receiver()->spans(), static fn ($span) => $span->name === 'hello'));
        $app->artisan(['hello'], ['LARAVEL_OCTANE' => '1']);

        self::assertCount($before + 1, array_filter(self::receiver()->spans(), static fn ($span) => $span->name === 'hello'));
    }

    public function test_a_command_inside_of_another_that_fails_has_failed(): void
    {
        $trace = self::runCommand('orders:audit');

        self::assertTrue($trace->get('orders:close')->hasFailed);
        self::assertFalse($trace->root()->hasFailed);
    }

    #[RequiresPhpExtension('posix')]
    public function test_a_message_is_sent_before_the_command_waits_for_the_next_one(): void
    {
        self::app()->artisan(['receipts:wait']);

        self::assertCount(2, array_filter(self::receiver()->spans(), static fn ($span) => $span->name === 'late receipt'));
    }

    private static function runCommand(string ...$arguments): Trace
    {
        $known = array_column(self::receiver()->spans(), 'traceId');
        self::app()->artisan(array_values($arguments));

        return self::receiver()->traceOf($arguments[0], $known);
    }
}
