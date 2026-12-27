<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Tests\Support;

use RuntimeException;

/** A program that runs next to the tests, and ends with them. */
final class Process
{
    /** @var resource */
    private $process;

    private readonly string $log;

    private ?int $exitCode = null;

    /**
     * @param  list<string>  $command
     * @param  array<string, string>  $env
     */
    public function __construct(array $command, array $env = [], ?string $folder = null)
    {
        $this->log = (string) tempnam(sys_get_temp_dir(), 'vitthas-log-');
        $output = ['file', $this->log, 'a'];
        $process = proc_open($command, [['file', '/dev/null', 'r'], $output, $output], $pipes, $folder, [...getenv(), ...$env]);
        if ($process === false) {
            throw new RuntimeException('Could not start '.implode(' ', $command));
        }
        $this->process = $process;
    }

    public static function freePort(): int
    {
        $socket = stream_socket_server('tcp://127.0.0.1:0');
        $name = (string) stream_socket_get_name($socket, false);
        fclose($socket);

        return (int) substr($name, (int) strrpos($name, ':') + 1);
    }

    public function waitForPort(int $port): void
    {
        for ($tries = 0; $tries < 200; $tries++) {
            $socket = @stream_socket_client("tcp://127.0.0.1:{$port}", timeout: 1);
            if ($socket !== false) {
                fclose($socket);

                return;
            }
            usleep(25_000);
        }
        throw new RuntimeException("Nothing listens on port {$port}. ".$this->log());
    }

    public function waitForLog(string $text): void
    {
        for ($tries = 0; $tries < 200; $tries++) {
            if (str_contains($this->log(), $text)) {
                return;
            }
            usleep(25_000);
        }
        throw new RuntimeException("The program never wrote \"{$text}\". ".$this->log());
    }

    public function log(): string
    {
        return (string) file_get_contents($this->log);
    }

    /** Waits until the program has ended, and gives its exit code. */
    public function wait(): int
    {
        // PHP only tells it once
        while ($this->exitCode === null) {
            $status = proc_get_status($this->process);
            if ($status['running']) {
                usleep(10_000);
            } else {
                $this->exitCode = $status['exitcode'];
            }
        }

        return $this->exitCode;
    }

    public function stop(): void
    {
        if (is_resource($this->process)) {
            proc_terminate($this->process);
            proc_close($this->process);
        }
    }

    public function __destruct()
    {
        $this->stop();
        @unlink($this->log);
    }
}
