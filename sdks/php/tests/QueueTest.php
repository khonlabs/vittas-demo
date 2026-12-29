<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests;

use PDO;
use PHPUnit\Framework\Attributes\RequiresPhpExtension;
use Vittas\Laravel\Tests\Support\App;
use Vittas\Laravel\Tests\Support\Process;
use Vittas\Laravel\Tests\Support\Receiver;
use Vittas\Laravel\Tests\Support\Trace;

final class QueueTest extends AppTestCase
{
    public function test_a_job_continues_the_trace_of_the_request_that_sent_it(): void
    {
        [$trace] = self::sendAndWork('fine');
        $sent = $trace->get('queue SendReceipt');
        $job = $trace->get('SendReceipt');

        // Both hang from the step that asked for it
        self::assertSame($sent->parentId, $job->parentId);
        self::assertSame('external', $sent->attribute('fw.layer'));
        self::assertSame(4, $sent->kind);
        self::assertSame('job', $job->attribute('fw.layer'));
        self::assertSame(5, $job->kind);
        self::assertSame('SendReceipt', $trace->parentOf('send Receipt')?->name);
    }

    public function test_a_job_that_another_job_sent_says_that_its_parent_ran_somewhere_else(): void
    {
        [$trace] = self::sendAndWork('twice');
        $jobs = array_values(array_filter($trace->spans, static fn ($span) => $span->name === 'SendReceipt'));

        self::assertCount(2, $jobs);
        self::assertSame($jobs[0]->id, $jobs[1]->parentId);
        // Otherwise Vittas takes the second one for a part of the first
        self::assertSame([true, true], array_column($jobs, 'hasRemoteParent'));
        self::assertFalse($trace->get('send Receipt')->hasRemoteParent);
    }

    public function test_a_job_passes_on_whether_others_keep_the_trace(): void
    {
        $app = self::app();
        foreach (['00', '01'] as $flags) {
            [$sent] = self::trace('GET', '/api/queue/passes-on', app: $app, flags: $flags);
            $app->artisan(['queue:work', '--stop-when-empty', '--sleep=0']);
            $job = self::receiver()->trace($sent->root()->traceId, 'SendReceipt')->get('SendReceipt');

            self::assertSame("00-{$job->traceId}-{$job->id}-{$flags}", file_get_contents("{$app->storage}/traceparent"));
        }
    }

    public function test_a_job_passes_on_what_the_opentelemetry_of_the_app_decided(): void
    {
        $app = self::app();
        foreach ([[0, '01', '00'], [1, '00', '01']] as [$keeps, $came, $goes]) {
            [$sent] = self::trace('GET', "/edge/own-opentelemetry/{$keeps}/queue", app: $app, flags: $came);
            $app->artisan(['queue:work', '--stop-when-empty', '--sleep=0']);
            $job = self::receiver()->trace($sent->root()->traceId, 'SendReceipt')->get('SendReceipt');

            self::assertSame("00-{$job->traceId}-{$job->id}-{$goes}", file_get_contents("{$app->storage}/traceparent"));
        }
    }

    public function test_a_job_says_which_queue_and_attempt_it_is_and_how_long_it_waited(): void
    {
        [$trace] = self::sendAndWork('fine');
        $job = $trace->get('SendReceipt');

        self::assertSame('default', $job->attribute('laravel.job.queue'));
        self::assertSame(1, $job->attribute('laravel.job.attempt'));
        self::assertGreaterThan(0, $job->attribute('laravel.job.waited_ms'));
        self::assertSame('database', $job->attribute('messaging.system'));
        self::assertSame('App\Jobs', $job->attribute('fw.module'));
    }

    public function test_every_attempt_of_a_job_is_a_job(): void
    {
        [$trace] = self::sendAndWork('broken', '--tries=2');
        $attempts = array_values(array_filter($trace->spans, static fn ($span) => $span->name === 'SendReceipt'));

        self::assertSame([1, 2], array_map(static fn ($span) => $span->attribute('laravel.job.attempt'), $attempts));
        self::assertSame([true, true], array_column($attempts, 'hasFailed'));
        self::assertSame('The printer is on fire', $attempts[0]->exception['exception.message']);
        self::assertNull($attempts[1]->attribute('laravel.job.waited_ms'));
    }

    public function test_a_job_that_says_itself_that_it_failed_has_failed(): void
    {
        [$trace] = self::sendAndWork('given-up');

        self::assertTrue($trace->get('SendReceipt')->hasFailed);
        self::assertSame('Nobody wants this receipt', $trace->get('SendReceipt')->exception['exception.message']);
    }

    public function test_a_job_that_takes_too_long_is_sent_before_the_worker_is_stopped(): void
    {
        [$trace] = self::sendAndWork('slow');

        self::assertGreaterThan(1_900, $trace->get('SendReceipt')->duration);
        self::assertSame(
            'Illuminate\Queue\TimeoutExceededException',
            $trace->get('SendReceipt')->exception['exception.type'],
        );
    }

    public function test_a_job_is_sent_although_laravel_can_not_store_that_it_failed(): void
    {
        $app = self::appWith([]);
        (new PDO("sqlite:{$app->storage}/database.sqlite"))->exec('drop table failed_jobs');
        [$trace] = self::sendAndWork('broken', app: $app);

        self::assertTrue($trace->get('SendReceipt')->hasFailed);
        self::assertSame(
            ['SendReceipt', 'INSERT failed_jobs'],
            array_column($trace->exceptions(), 'name'),
        );
    }

    public function test_a_job_that_waits_for_the_transaction_is_measured_when_it_is_sent(): void
    {
        [$trace, $answer] = self::trace('GET', '/api/queue-many');

        self::assertSame(200, $answer->status);
        self::assertGreaterThanOrEqual(
            $trace->get('COMMIT')->startedAt + $trace->get('COMMIT')->duration,
            $trace->get('queue SendReceipt')->startedAt,
        );
    }

    public function test_a_job_that_runs_in_the_request_is_a_step_of_it(): void
    {
        [$trace] = self::trace('GET', '/api/sync');

        self::assertSame('provider', $trace->get('SendReceipt')->attribute('fw.layer'));
        self::assertSame('GET /api/sync', $trace->parentOf('SendReceipt')?->name);
    }

    public function test_a_worker_with_nothing_to_do_sends_no_traces(): void
    {
        $app = self::appWith([]);
        $before = count(self::receiver()->spans());
        $worker = $app->artisan(['queue:work', '--stop-when-empty', '--sleep=0']);

        self::assertSame(0, $worker->wait(), $worker->log());
        self::assertCount($before, self::receiver()->spans());
    }

    public function test_a_queue_that_does_not_answer_is_an_error_of_the_step_that_sends_the_job(): void
    {
        $app = self::appWith(['REDIS_PORT' => '9', 'REDIS_CLIENT' => extension_loaded('redis') ? 'phpredis' : 'predis']);
        [$trace, $answer] = self::trace('GET', '/edge/queue-down', app: $app);

        self::assertSame(500, $answer->status);
        self::assertTrue($trace->get('queue SendReceipt')->hasFailed);
        self::assertSame(['queue SendReceipt'], array_column($trace->exceptions(), 'name'));
    }

    public function test_jobs_that_are_sent_all_at_once_find_their_trace(): void
    {
        $app = self::appWith([]);
        [$sent] = self::trace('GET', '/edge/bulk', app: $app);
        $app->artisan(['queue:work', '--stop-when-empty', '--sleep=0']);
        $trace = self::receiver()->trace($sent->root()->traceId, 'SendReceipt');

        self::assertCount(2, array_filter($trace->spans, static fn ($span) => $span->name === 'SendReceipt'));
        self::assertNotNull($trace->parentOf('SendReceipt'));
    }

    public function test_a_job_that_was_never_sent_has_no_step(): void
    {
        [$trace] = self::trace('GET', '/edge/rolled-back');

        self::assertNull($trace->find('queue SendReceipt'));
    }

    /** Laravel stops a worker whose job takes too long, and still counts the time right after the job. */
    #[RequiresPhpExtension('pcntl')]
    public function test_a_receiver_that_is_slow_does_not_use_up_the_time_of_a_job(): void
    {
        $receiver = new Receiver;
        $app = new App($receiver);
        $app->send('GET', '/api/queue/nap');
        $app->send('GET', '/api/queue/fine');
        $receiver->answerAfter(1_500);
        $worker = $app->artisan(['queue:work', '--stop-when-empty', '--sleep=0', '--tries=1']);

        self::assertSame(0, $worker->wait(), $worker->log());
        self::assertSame(2, substr_count($worker->log(), 'DONE'), $worker->log());
    }

    /** @return array{Trace, Process} */
    private static function sendAndWork(string $kind, string $option = '--tries=1', ?App $app = null): array
    {
        $app ??= self::app();
        [$sent] = self::trace('GET', "/api/queue/{$kind}", app: $app);
        $worker = $app->artisan(['queue:work', '--stop-when-empty', '--sleep=0', $option]);

        return [self::receiver()->trace($sent->root()->traceId, 'SendReceipt'), $worker];
    }
}
