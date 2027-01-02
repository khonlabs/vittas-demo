<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests\Support;

use Illuminate\Filesystem\Filesystem;

/** The app in the folder next to this one, with a database and a folder for its files of its own. */
final class App
{
    public const FOLDER = __DIR__.'/../app';

    public readonly string $storage;

    private ?Process $server = null;

    private int $port = 0;

    /** @var array<string, string> */
    public readonly array $env;

    /**
     * @param  array<string, string>  $env
     * @param  list<string>  $options  of PHP, such as `-d extension=opentelemetry`
     */
    public function __construct(Receiver $receiver, array $env = [], private readonly array $options = [])
    {
        $this->storage = sys_get_temp_dir().'/vittas-app-'.bin2hex(random_bytes(6));
        foreach (['app', 'logs', 'framework/cache/data', 'framework/sessions', 'framework/views'] as $folder) {
            mkdir("{$this->storage}/{$folder}", recursive: true);
        }
        touch("{$this->storage}/database.sqlite");
        $this->env = $env + [
            'APP_ENV' => 'local',
            'APP_DEBUG' => 'false',
            // Laravel finds the other packages in the folder of the SDK
            'COMPOSER_VENDOR_DIR' => dirname(__DIR__, 2).'/vendor',
            'APP_CONFIG_CACHE' => "{$this->storage}/config.php",
            'APP_EVENTS_CACHE' => "{$this->storage}/events.php",
            'APP_PACKAGES_CACHE' => "{$this->storage}/packages.php",
            'APP_ROUTES_CACHE' => "{$this->storage}/routes.php",
            'APP_SERVICES_CACHE' => "{$this->storage}/services.php",
            'DB_CONNECTION' => 'sqlite',
            'DB_DATABASE' => "{$this->storage}/database.sqlite",
            'LARAVEL_STORAGE_PATH' => $this->storage,
            'LOG_CHANNEL' => 'single',
            'LOG_LEVEL' => 'info',
            'MAIL_MAILER' => 'array',
            'QUEUE_CONNECTION' => 'database',
            'SESSION_DRIVER' => 'array',
            'CACHE_STORE' => 'array',
            'OTEL_EXPORTER_OTLP_ENDPOINT' => $receiver->address,
            'OTEL_EXPORTER_OTLP_HEADERS' => 'x-vittas-key=vt_test',
            'OTEL_SERVICE_NAME' => 'shop',
        ];
        $this->artisan(['migrate', '--force'], ['OTEL_SDK_DISABLED' => 'true']);
    }

    /**
     * @param  list<string>  $arguments
     * @param  array<string, string>  $env
     */
    public function artisan(array $arguments, array $env = []): Process
    {
        $process = new Process($this->php(['artisan', ...$arguments]), $env + $this->env, self::FOLDER);
        $process->wait();

        return $process;
    }

    /**
     * @param  list<string>  $arguments
     * @return list<string>
     */
    private function php(array $arguments): array
    {
        return [PHP_BINARY, '-d', 'variables_order=EGPCS', ...$this->options, ...$arguments];
    }

    /** Answers all of these addresses in a single process of Octane. */
    public function octane(string ...$addresses): Process
    {
        $process = new Process(
            $this->php([__DIR__.'/octane.php', ...array_values($addresses)]),
            ['LARAVEL_OCTANE' => '1'] + $this->env,
            self::FOLDER,
        );
        $process->wait();

        return $process;
    }

    private function port(): int
    {
        if ($this->server === null) {
            $this->port = Process::freePort();
            $this->server = new Process(
                $this->php(['-d', 'memory_limit=128M', '-S', "127.0.0.1:{$this->port}", '-t', 'public', 'public/index.php']),
                $this->env,
                self::FOLDER,
            );
            $this->server->waitForPort($this->port);
        }

        return $this->port;
    }

    /** What the server printed, where the SDK writes its warnings. */
    public function output(): string
    {
        return $this->server?->log() ?? '';
    }

    /**
     * @param  array<string, string>  $headers
     */
    public function send(string $method, string $path, array $headers = [], ?string $body = null): Answer
    {
        $request = curl_init("http://127.0.0.1:{$this->port()}{$path}");
        $received = [];
        curl_setopt_array($request, [
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_NOBODY => $method === 'HEAD',
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER => array_map(
                static fn (string $name, string $value) => "{$name}: {$value}",
                array_keys($headers),
                $headers,
            ),
            CURLOPT_HEADERFUNCTION => static function (mixed $request, string $line) use (&$received): int {
                if (str_contains($line, ':')) {
                    [$name, $value] = explode(':', $line, 2);
                    $received[strtolower($name)] = trim($value);
                }

                return strlen($line);
            },
        ]);
        if ($body !== null) {
            curl_setopt($request, CURLOPT_POSTFIELDS, $body);
        }
        $answer = curl_exec($request);

        return new Answer((int) curl_getinfo($request, CURLINFO_RESPONSE_CODE), $received, is_string($answer) ? $answer : '');
    }

    /**
     * Stays connected while the answer arrives, and notes when each part of it came.
     *
     * @param  array<string, string>  $headers
     * @param  int|null  $leaveAfter  milliseconds after which the caller has seen enough
     */
    public function follow(string $method, string $path, array $headers = [], ?int $leaveAfter = null): Followed
    {
        $request = curl_init("http://127.0.0.1:{$this->port()}{$path}");
        $startedAt = hrtime(true);
        $passed = static fn (): float => (hrtime(true) - $startedAt) / 1e6;
        $headersAt = $firstPartAt = null;
        curl_setopt_array($request, [
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_NOBODY => $method === 'HEAD',
            CURLOPT_HTTPHEADER => array_map(
                static fn (string $name, string $value) => "{$name}: {$value}",
                array_keys($headers),
                $headers,
            ),
            CURLOPT_TIMEOUT_MS => $leaveAfter ?? 10_000,
            CURLOPT_HEADERFUNCTION => static function (mixed $request, string $line) use (&$headersAt, $passed): int {
                $headersAt ??= $passed();

                return strlen($line);
            },
            CURLOPT_WRITEFUNCTION => static function (mixed $request, string $part) use (&$firstPartAt, $passed): int {
                $firstPartAt ??= $passed();

                return strlen($part);
            },
        ]);
        curl_exec($request);

        return new Followed($headersAt, $firstPartAt, $passed());
    }

    public function __destruct()
    {
        $this->server?->stop();
        (new Filesystem)->deleteDirectory($this->storage);
    }
}
