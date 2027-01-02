<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Core;

use Throwable;

/** One part of a request or job. */
final class Step
{
    /** Work that ends faster than this and calls nothing else does not help explain a slow request. */
    private const NOTABLE = 1_000_000;

    /** The first exceptions of a loop tell as much as thousands of the same. */
    private const MAX_REPORTED = 10;

    /** Work that calls itself again and again would never stop going deeper. */
    private const MAX_DEPTH = 100;

    /**
     * What OTLP has to say whether the parent ran somewhere else. Without it, Vittas takes a job that another job
     * put into the queue for a part of that one.
     */
    private const REMOTE_PARENT = 0x300;

    private const LOCAL_PARENT = 0x100;

    private int $startedAt;

    private ?int $endedAt = null;

    private ?string $id = null;

    private bool $isKept = false;

    /** It failed, and nobody knows yet what the caller got for it. */
    private bool $isUndecided = false;

    /** Why it failed, as the caller of the request is told and as Vittas shows it. */
    private ?string $status = null;

    /** @var list<array<string, string>> */
    private array $exceptions = [];

    /** @var list<Failure> what the app said about it with `Vittas::recordError()` or `report()` */
    private array $reported = [];

    /**
     * @param  array<string, string|int|float|bool>  $attributes
     */
    private function __construct(
        public readonly Entry $entry,
        public readonly ?Step $around,
        private string $name,
        public readonly Layer $layer,
        public readonly string $native,
        private array $attributes,
        private readonly Kind $kind,
        ?int $startedAt,
        public readonly int $depth,
    ) {
        $this->startedAt = $startedAt ?? Clock::now();
    }

    /**
     * Starts a step inside of what runs now. Gives nothing outside of a request or job.
     *
     * @param  string  $native  what Laravel calls it, such as `controller action`
     * @param  array<string, string|int|float|bool>  $attributes
     * @param  bool  $isLazy  leave it out when it was short, ended well and nothing ran inside
     * @param  bool  $isAside  what runs next is not a part of it, as with a request that goes on by itself
     */
    public static function start(
        string $name,
        Layer $layer,
        string $native,
        array $attributes = [],
        Kind $kind = Kind::Internal,
        bool $isLazy = false,
        bool $isAside = false,
        ?int $startedAt = null,
    ): ?self {
        $entry = Entry::current();
        if ($entry === null || ! $entry->hasRoom()) {
            return null;
        }
        $entry->calls->pass();
        $around = $entry->now();
        if ($around->depth === self::MAX_DEPTH) {
            return null;
        }
        $step = new self($entry, $around, $name, $layer, $native, $attributes, $kind, $startedAt, $around->depth + 1);
        if (! $isAside) {
            $entry->enter($step);
        }
        if (! $isLazy) {
            $step->keep();
        }

        return $step;
    }

    /**
     * The request or job itself, which is always sent.
     *
     * @param  array<string, string|int|float|bool>  $attributes
     */
    public static function root(
        Entry $entry,
        string $name,
        Layer $layer,
        string $native,
        array $attributes,
        Kind $kind,
        ?int $startedAt,
    ): self {
        $step = new self($entry, null, $name, $layer, $native, $attributes, $kind, $startedAt, 0);
        $step->isKept = true;

        return $step;
    }

    public function id(): string
    {
        return $this->id ??= bin2hex(random_bytes(8));
    }

    /** For work that had to wait for something else first, which has a step of its own. */
    public function restart(): void
    {
        $this->startedAt = Clock::now();
    }

    /** How long it has been going on, in milliseconds. */
    public function age(): float
    {
        return $this->since(Clock::now());
    }

    /** Milliseconds from its start until this moment. */
    public function since(int $at): float
    {
        return Clock::toMilliseconds($at - $this->startedAt);
    }

    public function isOpen(): bool
    {
        return $this->endedAt === null;
    }

    public function attribute(string $name): string|int|float|bool|null
    {
        return $this->attributes[$name] ?? null;
    }

    /** The server that the step calls, such as `db:5432`, or nothing. */
    public function server(): ?string
    {
        $host = $this->attributes[Names::SERVER] ?? null;
        $port = $this->attributes[Names::PORT] ?? null;
        if ($host === null || ($this->layer !== Layer::External && $this->layer !== Layer::Db)) {
            return null;
        }

        return $port === null ? (string) $host : "{$host}:{$port}";
    }

    /**
     * Adds what is known only after the step has started. An empty value says nothing.
     *
     * @param  array<string, string|int|float|bool|null>  $attributes
     */
    public function describe(array $attributes): void
    {
        foreach ($attributes as $name => $value) {
            if ($value !== null && $value !== '') {
                $this->attributes[$name] = $value;
            }
        }
    }

    public function name(): string
    {
        return $this->name;
    }

    public function rename(string $name): void
    {
        $this->name = $name;
    }

    /** Makes sure that the step is sent, however short it was. */
    public function keep(): void
    {
        for ($step = $this; $step !== null && ! $step->isKept; $step = $step->around) {
            $step->isKept = true;
            if ($step->endedAt !== null && ! $step->isUndecided) {
                $step->entry->send($step);
            }
        }
    }

    /** Remembers an exception that the app caught, because the step goes on or answers by itself. */
    public function report(Failure $failure): void
    {
        if (! $this->isOpen()) {
            // Work after the answer belongs to a request that has ended
            $failure->record($this, Outcome::Unknown);
        } elseif (count($this->reported) < self::MAX_REPORTED) {
            $failure->hasStep = true;
            $this->reported[] = $failure;
        }
    }

    /**
     * Laravel is going to say when it worked, and not when it failed.
     *
     * @param  string  $kind  An exception ends no more than one of each
     * @param  class-string  $failure  the exception that it can fail with
     */
    public function waitFor(string $kind, string $failure): void
    {
        $this->entry->calls->open($kind, $this, $failure);
    }

    /** It ends by itself after all, or has not really started. */
    public function stopWaiting(): void
    {
        $this->entry->calls->forget($this);
    }

    /** Ends the step, and whatever is still open inside it. */
    public function end(?Throwable $thrown = null, ?int $at = null): void
    {
        if ($this->endedAt !== null) {
            return;
        }
        $failure = $thrown === null ? null : $this->entry->failureOf($thrown, $this->server());
        $this->entry->leave($this, $failure);
        $this->finish($failure, $at);
    }

    /** Only for the entry, which knows what is open inside of what. */
    public function finish(?Failure $failure, ?int $at = null): void
    {
        $this->endedAt = max($at ?? Clock::now(), $this->startedAt);
        // The first one describes the step, and the one that ended it says the most
        $failures = $failure === null
            ? $this->reported
            : [$failure, ...array_filter($this->reported, static fn (Failure $other) => $other !== $failure)];
        if ($failures !== []) {
            $this->isUndecided = true;
            $this->entry->whenDecided($this, $failures);
        } elseif ($this->isKept) {
            $this->entry->send($this);
        } elseif ($this->endedAt - $this->startedAt >= self::NOTABLE) {
            $this->keep();
        }
    }

    /** The step waited to know what the caller got for its failure, and can be sent now. */
    public function release(): void
    {
        $this->isUndecided = false;
        if ($this->isKept) {
            $this->entry->send($this);
        } else {
            $this->keep();
        }
    }

    /** For an answer that says by itself that it is an error, such as a status of 500. */
    public function markFailed(string $status = ''): void
    {
        $this->status ??= $status;
    }

    /** @param  array<string, string>  $exception */
    public function addException(array $exception): void
    {
        $this->exceptions[] = $exception;
    }

    /** About how many bytes its texts take. */
    public function weight(): int
    {
        $weight = 0;
        foreach ([$this->attributes, ...$this->exceptions] as $values) {
            foreach ($values as $value) {
                $weight += is_string($value) ? strlen($value) : 0;
            }
        }

        return $weight;
    }

    /**
     * A span as OTLP writes it in JSON.
     *
     * @return array<string, mixed>
     */
    public function toSpan(): array
    {
        $endedAt = (string) ($this->endedAt ?? Clock::now());
        $span = [
            'traceId' => $this->entry->traceId,
            'spanId' => $this->id(),
            'name' => $this->name,
            'kind' => $this->kind->value,
            'startTimeUnixNano' => (string) $this->startedAt,
            'endTimeUnixNano' => $endedAt,
            'attributes' => Otlp::attributes([
                Names::FRAMEWORK => 'laravel',
                Names::LAYER => $this->layer->value,
                Names::NATIVE => $this->native,
            ] + $this->attributes),
        ];
        $parent = $this->around?->id() ?? $this->entry->parentId;
        if ($parent !== null) {
            $span['parentSpanId'] = $parent;
            $span['flags'] = $this->around === null ? self::REMOTE_PARENT : self::LOCAL_PARENT;
        }
        if ($this->status !== null) {
            $span['status'] = ['code' => 2, 'message' => $this->status];
        }
        foreach ($this->exceptions as $exception) {
            $span['events'][] = [
                'name' => 'exception',
                'timeUnixNano' => $endedAt,
                'attributes' => Otlp::attributes($exception),
            ];
        }

        return $span;
    }
}
