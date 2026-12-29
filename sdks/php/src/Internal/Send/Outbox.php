<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Send;

use Closure;
use Vittas\Laravel\Internal\Core\Step;

/** What was measured and not sent yet. */
final class Outbox
{
    /** Enough for one request to the receiver. */
    public const BATCH = 512;

    /** An app that writes a lot to its log must not run out of memory because of what waits here. */
    private const MAX_BYTES = 1_000_000;

    /** @var list<Step> */
    private array $steps = [];

    /** @var array<string, list<string>> by the logger that wrote them */
    private array $lines = [];

    private int $size = 0;

    private int $bytes = 0;

    /** @param  Closure(): void  $whenGrown */
    public function __construct(private readonly Closure $whenGrown) {}

    public function hasBatch(): bool
    {
        return $this->size >= self::BATCH;
    }

    /** Whether it should not grow any more. */
    public function isFull(): bool
    {
        return $this->size >= 2 * self::BATCH || $this->bytes >= self::MAX_BYTES;
    }

    public function addStep(Step $step): void
    {
        $this->steps[] = $step;
        $this->grow();
    }

    /** @param  string  $line  a line of a log as OTLP writes it in JSON */
    public function addLine(string $logger, string $line): void
    {
        $this->lines[$logger][] = $line;
        $this->bytes += strlen($line);
        $this->grow();
    }

    private function grow(): void
    {
        $this->size++;
        ($this->whenGrown)();
    }

    /** @return array{list<Step>, array<string, list<string>>} the steps, and the lines by their logger */
    public function take(): array
    {
        $taken = [$this->steps, $this->lines];
        $this->steps = $this->lines = [];
        $this->size = $this->bytes = 0;

        return $taken;
    }
}
