<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests\Support;

use Closure;
use RuntimeException;

/** What the app has sent. */
final class Receiver
{
    public readonly string $address;

    private readonly string $folder;

    private readonly Process $process;

    /** @var array<string, array{key: string|null, status: int, size: int, body: array<string, mixed>}> by file */
    private array $read = [];

    public function __construct()
    {
        $this->folder = sys_get_temp_dir().'/vittas-received-'.bin2hex(random_bytes(6));
        mkdir($this->folder);
        $port = Process::freePort();
        $this->address = "http://127.0.0.1:{$port}";
        $this->process = new Process(
            [PHP_BINARY, '-S', "127.0.0.1:{$port}", __DIR__.'/server.php'],
            ['RECEIVED' => $this->folder, 'PHP_CLI_SERVER_WORKERS' => '4'],
        );
        $this->process->waitForPort($port);
    }

    public function answerWith(int $status): void
    {
        file_put_contents("{$this->folder}/status", (string) $status);
    }

    /** @param  int  $milliseconds  that each request with traces has to wait */
    public function answerAfter(int $milliseconds): void
    {
        file_put_contents("{$this->folder}/delay", (string) $milliseconds);
    }

    /** @return list<array{key: string|null, status: int, size: int, body: array<string, mixed>}> */
    public function requests(string $signal): array
    {
        return array_map(
            fn (string $file) => $this->read[$file] ??= json_decode((string) file_get_contents($file), true),
            glob("{$this->folder}/{$signal}-*.json") ?: [],
        );
    }

    /** @return list<Span> */
    public function spans(): array
    {
        $spans = [];
        foreach ($this->requests('traces') as ['body' => $body]) {
            foreach ($body['resourceSpans'] as $part) {
                foreach ($part['scopeSpans'][0]['spans'] as $span) {
                    $spans[] = new Span($span, $part['resource']['attributes']);
                }
            }
        }

        return $spans;
    }

    /** @return list<array{logger: string, line: array<string, mixed>, attributes: array<string, mixed>}> */
    public function lines(): array
    {
        $lines = [];
        foreach ($this->requests('logs') as ['body' => $body]) {
            foreach ($body['resourceLogs'][0]['scopeLogs'] as $scope) {
                foreach ($scope['logRecords'] as $line) {
                    $lines[] = [
                        'logger' => $scope['scope']['name'],
                        'line' => $line,
                        'attributes' => Span::read($line['attributes']),
                    ];
                }
            }
        }

        return $lines;
    }

    /** @return array<string, array<string, mixed>> by name */
    public function metrics(): array
    {
        $metrics = [];
        foreach ($this->requests('metrics') as ['body' => $body]) {
            foreach ($body['resourceMetrics'][0]['scopeMetrics'][0]['metrics'] as $metric) {
                $metrics[$metric['name']] = $metric;
            }
        }

        return $metrics;
    }

    /**
     * The app sends after it has answered, so what a test looks for can take a moment.
     *
     * @template T
     *
     * @param  Closure(): (T|null|false)  $find
     * @return T
     */
    public static function waitFor(string $what, Closure $find): mixed
    {
        for ($tries = 0; $tries < 300; $tries++) {
            $found = $find();
            if ($found !== null && $found !== false && $found !== []) {
                return $found;
            }
            usleep(20_000);
        }
        throw new RuntimeException("The app never sent {$what}");
    }

    /** The whole trace of one request or job. */
    public function trace(string $traceId, string $root = ''): Trace
    {
        $spans = fn () => array_values(array_filter($this->spans(), static fn (Span $span) => $span->traceId === $traceId));
        self::waitFor("the trace {$traceId}", static fn () => array_filter(
            $spans(),
            static fn (Span $span) => $span->kind !== 1 && $span->kind !== 3 && str_contains($span->name, $root),
        ));

        return new Trace($spans());
    }

    /**
     * The newest trace of a job, which nobody gave an ID.
     *
     * @param  list<string>  $known  IDs of the traces from before, so that a late trace is waited for
     */
    public function traceOf(string $name, array $known = []): Trace
    {
        $root = self::waitFor("a trace of {$name}", function () use ($name, $known) {
            foreach (array_reverse($this->spans()) as $span) {
                if ($span->name === $name && $span->attribute('fw.layer') === 'job' && ! in_array($span->traceId, $known, true)) {
                    return $span;
                }
            }

            return null;
        });

        return new Trace(array_values(array_filter(
            $this->spans(),
            static fn (Span $span) => $span->traceId === $root->traceId,
        )));
    }

    public function __destruct()
    {
        $this->process->stop();
        array_map(unlink(...), glob("{$this->folder}/*") ?: []);
        rmdir($this->folder);
    }
}
