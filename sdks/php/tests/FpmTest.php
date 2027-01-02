<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests;

use hollodotme\FastCGI\Client;
use hollodotme\FastCGI\Requests\GetRequest;
use hollodotme\FastCGI\SocketConnections\NetworkSocket;
use PHPUnit\Framework\Attributes\TestWith;
use Vittas\Laravel\Internal\Metrics\FpmPool;
use Vittas\Laravel\Tests\Support\App;
use Vittas\Laravel\Tests\Support\Process;
use Vittas\Laravel\Tests\Support\Receiver;
use Vittas\Laravel\Tests\Support\Span;
use Vittas\Laravel\Tests\Support\Trace;

/** With PHP-FPM, which most Laravel apps run in. */
final class FpmTest extends AppTestCase
{
    private const PROCESSES = 40;

    private static ?App $app = null;

    private static ?Process $server = null;

    private static int $port = 0;

    private static string $config = '';

    protected function setUp(): void
    {
        if (self::$server === null) {
            $program = self::program('php-fpm'.PHP_MAJOR_VERSION.'.'.PHP_MINOR_VERSION, 'php-fpm');
            self::$app = new App(self::receiver());
            self::$port = Process::freePort();
            self::$config = (string) tempnam(sys_get_temp_dir(), 'vittas-fpm-');
            file_put_contents(self::$config, implode("\n", [
                '[global]',
                'error_log = /dev/stderr',
                '[www]',
                'listen = 127.0.0.1:'.self::$port,
                'pm = static',
                'pm.max_children = '.self::PROCESSES,
                'clear_env = no',
                // As in both files of settings that PHP comes with. An event stream of Laravel 12.0 breaks without it
                'php_admin_value[output_buffering] = 4096',
            ]));
            // It wants to know who to run as, and leaves that out when a normal user starts it
            self::$server = new Process(
                [$program, '--nodaemonize', '--allow-to-run-as-root', '--fpm-config', self::$config],
                self::$app->env,
            );
            // The port is open before all processes of the pool are there
            self::$server->waitForLog('ready to handle connections');
        }
    }

    public static function tearDownAfterClass(): void
    {
        self::$server?->stop();
        self::$server = self::$app = null;
        if (self::$config !== '') {
            unlink(self::$config);
        }
    }

    public function test_the_caller_has_the_answer_before_anything_is_sent(): void
    {
        $trace = self::ask('/api/health');

        self::assertSame('GET /api/health', $trace->root()->name);
        self::assertSame(200, $trace->root()->attribute('http.response.status_code'));
        self::assertNotNull($trace->find('boot the app'));
    }

    public function test_all_processes_of_a_pool_are_one_instance(): void
    {
        self::assertSame(gethostname().':www', self::ask('/api/health')->root()->resource['service.instance.id']);
    }

    public function test_the_pool_says_how_busy_it_is_unless_asking_could_crash_php(): void
    {
        self::ask('/api/health');
        $metrics = Receiver::waitFor(
            'the metrics of the pool',
            static fn () => isset(self::receiver()->metrics()['process.memory.usage']) ? self::receiver()->metrics() : null,
        );
        if (! FpmPool::isSafeToAsk()) {
            self::assertArrayNotHasKey('php.fpm.process.count', $metrics);

            return;
        }
        $byState = [];
        foreach ($metrics['php.fpm.process.count']['gauge']['dataPoints'] as $point) {
            $byState[Span::read($point['attributes'])['php.fpm.process.state']] = $point['asDouble'];
        }

        self::assertEquals(self::PROCESSES, array_sum($byState));
        self::assertGreaterThanOrEqual(1, $byState['active']);
        self::assertEquals(0, $metrics['php.fpm.queue.length']['gauge']['dataPoints'][0]['asDouble']);
    }

    public function test_a_caller_does_not_wait_for_the_sdk_after_an_exit(): void
    {
        self::receiver()->answerAfter(800);
        $traceId = bin2hex(random_bytes(16));
        $startedAt = microtime(true);
        $answer = (new Client)->sendRequest(self::connection(), self::request('/edge/exit', $traceId));
        $took = microtime(true) - $startedAt;
        self::receiver()->answerAfter(0);

        self::assertSame('bye and goodbye', $answer->getBody());
        self::assertLessThan(0.6, $took);
        self::assertSame('GET /edge/exit', self::receiver()->trace($traceId)->root()->name);
    }

    #[TestWith(['/open/events'])]
    #[TestWith(['/open/framework'])]
    #[TestWith(['/open/without-laravel'])]
    public function test_an_answer_that_stays_open_began_when_the_caller_got_the_first_of_it(string $path): void
    {
        $traceId = bin2hex(random_bytes(16));
        $request = self::request($path, $traceId);
        $startedAt = hrtime(true);
        $cameAt = null;
        $request->addPassThroughCallbacks(static function () use (&$cameAt, $startedAt): void {
            $cameAt ??= (hrtime(true) - $startedAt) / 1e6;
        });
        (new Client)->sendRequest(self::connection(), $request);
        $endedAt = (hrtime(true) - $startedAt) / 1e6;
        $root = self::receiver()->trace($traceId)->root();

        self::assertNotNull($cameAt);
        self::assertEqualsWithDelta($cameAt, $root->attribute('fw.answered_ms'), 150);
        self::assertEqualsWithDelta($endedAt, $root->duration, 150);
        self::assertGreaterThan($cameAt + 150, $root->duration);
    }

    public function test_no_process_dies_when_many_requests_end_at_the_same_time(): void
    {
        $client = new Client;
        $traceIds = [];
        foreach (range(1, 10) as $round) {
            foreach (range(1, self::PROCESSES) as $request) {
                $traceIds[] = $traceId = bin2hex(random_bytes(16));
                $client->sendAsyncRequest(self::connection(), self::request('/api/health', $traceId));
            }
            $client->waitForResponses();
        }
        foreach ($traceIds as $traceId) {
            self::receiver()->trace($traceId);
        }

        self::assertStringNotContainsString('exited on signal', (string) self::$server?->log());
    }

    private static function ask(string $path): Trace
    {
        $traceId = bin2hex(random_bytes(16));
        $answer = (new Client)->sendRequest(self::connection(), self::request($path, $traceId));
        self::assertSame('{"ok":true}', $answer->getBody(), $answer->getError().self::$server?->log());

        return self::receiver()->trace($traceId);
    }

    private static function connection(): NetworkSocket
    {
        return new NetworkSocket('127.0.0.1', self::$port);
    }

    private static function request(string $path, string $traceId): GetRequest
    {
        $request = new GetRequest(realpath(App::FOLDER).'/public/index.php');
        $request->setRequestUri($path);
        $request->setCustomVar('SCRIPT_NAME', '/index.php');
        $request->setCustomVar('HTTP_HOST', 'shop.example.com');
        $request->setCustomVar('HTTP_TRACEPARENT', "00-{$traceId}-00f067aa0ba902b7-01");

        return $request;
    }
}
