<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Tests;

use hollodotme\FastCGI\Client;
use hollodotme\FastCGI\Requests\GetRequest;
use hollodotme\FastCGI\SocketConnections\NetworkSocket;
use Vitthas\Laravel\Tests\Support\App;
use Vitthas\Laravel\Tests\Support\Process;
use Vitthas\Laravel\Tests\Support\Receiver;
use Vitthas\Laravel\Tests\Support\Span;
use Vitthas\Laravel\Tests\Support\Trace;

/** With PHP-FPM, which most Laravel apps run in. */
final class FpmTest extends AppTestCase
{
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
            self::$config = (string) tempnam(sys_get_temp_dir(), 'vitthas-fpm-');
            file_put_contents(self::$config, implode("\n", [
                '[global]',
                'error_log = /dev/stderr',
                '[www]',
                'listen = 127.0.0.1:'.self::$port,
                'pm = static',
                'pm.max_children = 2',
                'clear_env = no',
            ]));
            // It wants to know who to run as, and leaves that out when a normal user starts it
            self::$server = new Process(
                [$program, '--nodaemonize', '--allow-to-run-as-root', '--fpm-config', self::$config],
                self::$app->env,
            );
            self::$server->waitForPort(self::$port);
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

    public function test_the_pool_says_how_busy_it_is(): void
    {
        self::ask('/api/health');
        $processes = Receiver::waitFor(
            'the processes of the pool',
            static fn () => self::receiver()->metrics()['php.fpm.process.count'] ?? null,
        );
        $byState = [];
        foreach ($processes['gauge']['dataPoints'] as $point) {
            $byState[Span::read($point['attributes'])['php.fpm.process.state']] = $point['asDouble'];
        }

        self::assertEquals(2, array_sum($byState));
        self::assertGreaterThanOrEqual(1, $byState['active']);
        self::assertEquals(0, self::receiver()->metrics()['php.fpm.queue.length']['gauge']['dataPoints'][0]['asDouble']);
    }

    private static function ask(string $path): Trace
    {
        $traceId = bin2hex(random_bytes(16));
        $request = new GetRequest(realpath(App::FOLDER).'/public/index.php');
        $request->setRequestUri($path);
        $request->setCustomVar('SCRIPT_NAME', '/index.php');
        $request->setCustomVar('HTTP_HOST', 'shop.example.com');
        $request->setCustomVar('HTTP_TRACEPARENT', "00-{$traceId}-00f067aa0ba902b7-01");
        $answer = (new Client)->sendRequest(new NetworkSocket('127.0.0.1', self::$port), $request);
        self::assertSame('{"ok":true}', $answer->getBody(), $answer->getError().self::$server?->log());

        return self::receiver()->trace($traceId);
    }
}
