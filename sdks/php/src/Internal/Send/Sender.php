<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Send;

use CurlHandle;
use CurlMultiHandle;

/**
 * Sends everything that waits, several requests at once. This happens after the caller of a request has its
 * answer, and still keeps a worker of PHP busy, so it gives up soon.
 */
final class Sender
{
    private const CONNECT_TIMEOUT = 1_000;

    private const TIMEOUT = 2_000;

    /** In seconds. Longer than this is too long to have every request wait for it. */
    private const SLOW = 1;

    /**
     * For each kind of data, compressed. Dropping new data is better than using memory without end. What came first says
     * how the trouble began.
     */
    private const MAX_WAITING = 8_000_000;

    /** Keeps connections open for the next time, in a process that lives longer than one request. */
    private ?CurlMultiHandle $requests = null;

    /** @var list<array{Signal, string, int}> what was compressed, and how many items are in it */
    private array $waiting = [];

    /** @var array<string, int> how many bytes wait of each kind of data */
    private array $sizes = [];

    public function __construct(
        private readonly string $endpoint,
        private readonly string $apiKey,
        private readonly Connection $connection,
    ) {}

    /**
     * @param  string  $payload  what OTLP calls a request, in JSON
     * @param  int  $count  how many steps, lines or numbers are in it
     */
    public function add(Signal $signal, string $payload, int $count): void
    {
        $this->keep($signal, (string) gzencode($payload, 1), $count);
    }

    private function keep(Signal $signal, string $body, int $count): void
    {
        $size = ($this->sizes[$signal->value] ?? 0) + strlen($body);
        if ($size > self::MAX_WAITING) {
            $this->connection->dropped($count);

            return;
        }
        $this->sizes[$signal->value] = $size;
        $this->waiting[] = [$signal, $body, $count];
    }

    public function send(): void
    {
        if ($this->waiting === [] || $this->connection->isPaused()) {
            return;
        }
        $this->connection->startTrying();
        $batches = $this->waiting;
        $this->waiting = [];
        $this->sizes = [];
        $answers = [];
        $startedAt = hrtime(true);
        foreach ($this->post($batches) as $index => $status) {
            [$signal] = $batches[$index];
            $answers[$signal->value][] = $status;
            if (Connection::isTemporary($status)) {
                $this->keep(...$batches[$index]);
            }
        }
        $this->connection->report(array_map(
            // No answer at all is worse than any other
            static fn (array $statuses) => in_array(0, $statuses, true) ? 0 : max($statuses),
            $answers,
        ), isSlow: hrtime(true) - $startedAt > self::SLOW * 1e9);
    }

    /**
     * @param  list<array{Signal, string, int}>  $batches
     * @return list<int> the status of each answer, or 0 when there was none
     */
    private function post(array $batches): array
    {
        $this->requests ??= self::open();
        $sending = array_map(fn (array $batch) => $this->request($batch[0], $batch[1]), $batches);
        foreach ($sending as $request) {
            curl_multi_add_handle($this->requests, $request);
        }
        do {
            $status = curl_multi_exec($this->requests, $running);
            if ($running > 0 && curl_multi_select($this->requests, 0.1) === -1) {
                // There is nothing to wait for yet
                usleep(1_000);
            }
        } while ($running > 0 && $status === CURLM_OK);
        $answers = [];
        foreach ($sending as $request) {
            $answers[] = curl_getinfo($request, CURLINFO_RESPONSE_CODE);
            curl_multi_remove_handle($this->requests, $request);
        }

        return $answers;
    }

    private static function open(): CurlMultiHandle
    {
        $requests = curl_multi_init();
        curl_multi_setopt($requests, CURLMOPT_MAX_HOST_CONNECTIONS, 3);

        return $requests;
    }

    private function request(Signal $signal, string $body): CurlHandle
    {
        $request = curl_init();
        if (PHP_SAPI !== 'cli' && function_exists('curl_share_init_persistent')) {
            // Since PHP 8.5, the next request to the app can go on with the connection of this one.
            // A command keeps it in `$requests`, because the copies that `pcntl_fork` makes would all use the shared one.
            curl_setopt($request, CURLOPT_SHARE, curl_share_init_persistent([CURL_LOCK_DATA_CONNECT, CURL_LOCK_DATA_DNS]));
        }
        curl_setopt_array($request, [
            CURLOPT_URL => "{$this->endpoint}/v1/{$signal->value}",
            CURLOPT_POSTFIELDS => $body,
            CURLOPT_HTTPHEADER => [
                'Content-Type: application/json',
                'Content-Encoding: gzip',
                Settings::API_KEY_HEADER.": {$this->apiKey}",
                // Curl asks first when a body is large, and waits a second for an answer
                'Expect:',
            ],
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT_MS => self::CONNECT_TIMEOUT,
            CURLOPT_TIMEOUT_MS => self::TIMEOUT,
            // A worker of a queue uses signals for its own timeout
            CURLOPT_NOSIGNAL => true,
        ]);

        return $request;
    }
}
