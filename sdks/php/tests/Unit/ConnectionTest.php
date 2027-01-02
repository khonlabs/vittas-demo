<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests\Unit;

use Illuminate\Filesystem\Filesystem;
use PHPUnit\Framework\TestCase;
use Vittas\Laravel\Internal\Send\Connection;
use Vittas\Laravel\Internal\Send\Sender;
use Vittas\Laravel\Internal\Send\Shared;
use Vittas\Laravel\Internal\Send\Signal;
use Vittas\Laravel\Tests\Support\Receiver;

final class ConnectionTest extends TestCase
{
    private string $folder;

    protected function setUp(): void
    {
        $this->folder = sys_get_temp_dir().'/vittas-shared-'.bin2hex(random_bytes(6));
        mkdir($this->folder);
        ini_set('error_log', "{$this->folder}/log");
    }

    protected function tearDown(): void
    {
        ini_restore('error_log');
        (new Filesystem)->deleteDirectory($this->folder);
    }

    public function test_only_one_process_waits_for_a_receiver_that_did_not_answer_before(): void
    {
        [$one, $other] = [$this->process(), $this->process()];
        $one->report(['traces' => 0]);
        $other->load();
        self::assertTrue($other->isPaused());

        usleep(1_100_000);
        $one->load();
        self::assertFalse($one->isPaused());
        $one->startTrying();
        $other->load();
        self::assertTrue($other->isPaused());

        $one->report(['traces' => 200]);
        $other->load();
        self::assertFalse($other->isPaused());
    }

    /** Some proxies answer 404 while the receiver behind them restarts. */
    public function test_data_is_sent_again_after_a_404_but_not_right_away(): void
    {
        $receiver = new Receiver;
        $sender = new Sender($receiver->address, 'vt_test', $this->process());
        $sender->add(Signal::Logs, '{"resourceLogs":[]}', 1);
        $receiver->answerWith(404);
        $sender->send();
        $receiver->answerWith(200);
        $sender->send();
        self::assertSame([404], array_column($receiver->requests('logs'), 'status'));

        usleep(1_100_000);
        $sender->send();
        self::assertSame([404, 200], array_column($receiver->requests('logs'), 'status'));
    }

    public function test_memory_has_an_end_while_the_receiver_is_away_and_each_kind_of_data_has_its_own(): void
    {
        // PHPUnit has put its own file there since `setUp`
        ini_set('error_log', "{$this->folder}/log");
        $receiver = new Receiver;
        $sender = new Sender($receiver->address, 'vt_test', $this->process());
        // Half of it is left when it is compressed
        $large = static fn () => '{"x":"'.bin2hex(random_bytes(1_500_000)).'"}';
        foreach (range(1, 8) as $time) {
            $sender->add(Signal::Logs, $large(), 100);
        }
        $sender->add(Signal::Traces, '{"resourceSpans":[]}', 1);
        $receiver->answerWith(503);
        $sender->send();
        self::assertCount(1, $receiver->requests('traces'));
        self::assertLessThan(8, count($receiver->requests('logs')));
        self::assertSame(1, substr_count($this->log(), 'so new data is dropped for now'), $this->log());

        $receiver->answerWith(200);
        usleep(1_100_000);
        $sender->send();
        self::assertMatchesRegularExpression('/Sending data works again, and \d00 steps, lines or numbers are lost/', $this->log());
    }

    public function test_a_batch_that_is_refused_is_said_once_and_the_next_one_is_sent_right_away(): void
    {
        // PHPUnit has put its own file there since `setUp`
        ini_set('error_log', "{$this->folder}/log");
        foreach ([413, 200, 413, 200] as $status) {
            $process = $this->process();
            $process->load();
            $process->report(['traces' => $status, 'logs' => $status, 'metrics' => 200]);
            self::assertFalse($process->isPaused());
        }

        self::assertSame(1, substr_count((string) file_get_contents("{$this->folder}/log"), '[vittas]'));
        self::assertStringContainsString('answered HTTP 413', (string) file_get_contents("{$this->folder}/log"));
    }

    public function test_a_receiver_that_is_away_is_said_once_whatever_else_got_through(): void
    {
        ini_set('error_log', "{$this->folder}/log");
        $process = $this->process();
        foreach ([['logs' => 503, 'traces' => 200], ['traces' => 200, 'logs' => 503], ['traces' => 0]] as $answers) {
            $process->report($answers);
            self::assertTrue($process->isPaused());
        }
        $process->report(['traces' => 200]);
        $said = (string) file_get_contents("{$this->folder}/log");

        self::assertSame(2, substr_count($said, '[vittas]'), $said);
        self::assertStringEndsWith("Sending data works again\n", $said);
    }

    public function test_a_clock_that_was_set_back_does_not_stop_everything_until_that_time_comes_again(): void
    {
        $this->shared()->write('connection', ['failures' => 1, 'until' => microtime(true) + 3_600]);
        $process = $this->process();
        $process->load();

        self::assertFalse($process->isPaused());
    }

    public function test_what_processes_tell_each_other_is_replaced_and_leaves_no_other_files(): void
    {
        $this->shared()->write('version', ['version' => 'a']);
        $this->shared()->write('version', ['version' => 'b']);

        self::assertSame(['version' => 'b'], $this->shared()->read('version'));
        self::assertCount(1, glob("{$this->folder}/vittas-*") ?: []);
    }

    private function log(): string
    {
        return (string) @file_get_contents("{$this->folder}/log");
    }

    private function process(): Connection
    {
        return new Connection('http://vittas:4318', $this->shared());
    }

    private function shared(): Shared
    {
        return new Shared($this->folder, 'shop');
    }
}
