<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Send;

use Closure;
use Vitthas\Laravel\Internal\Core\Step;

/** What was measured and not sent yet. */
final class Outbox
{
    /** Enough for one request to the receiver. */
    public const BATCH = 512;

    /** @var list<Step> */
    private array $steps = [];

    /** @var array<string, list<array<string, mixed>>> by the logger that wrote them */
    private array $lines = [];

    private int $size = 0;

    /** @param  Closure(int): void  $whenGrown  gets how much there is now */
    public function __construct(private readonly Closure $whenGrown) {}

    public function size(): int
    {
        return $this->size;
    }

    public function addStep(Step $step): void
    {
        $this->steps[] = $step;
        $this->grow();
    }

    /** @param  array<string, mixed>  $line  a line of a log as OTLP writes it in JSON */
    public function addLine(string $logger, array $line): void
    {
        $this->lines[$logger][] = $line;
        $this->grow();
    }

    private function grow(): void
    {
        ($this->whenGrown)(++$this->size);
    }

    /** @return list<list<Step>> */
    public function takeSteps(): array
    {
        $steps = $this->steps;
        $this->steps = [];
        $this->size = 0;

        return array_chunk($steps, self::BATCH);
    }

    /** @return array<string, list<array<string, mixed>>> */
    public function takeLines(): array
    {
        $lines = $this->lines;
        $this->lines = [];

        return $lines;
    }
}
