<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Core;

use Throwable;
use Vittas\Laravel\Internal\Send\Outbox;

/**
 * The request or job that steps belong to.
 *
 * Whether an exception in one of them is a failure depends on how it ends: a service that finds nothing
 * throws one as well, and the caller gets a 404 for it.
 */
final class Entry
{
    /** A job that goes through a whole table would otherwise fill the memory with its queries. */
    private const MAX_STEPS = 4_096;

    /**
     * A command that listens for something never ends, and would keep each of its failures until then. One exception
     * passes through at most 100 steps, so when more than this are waiting, the app has long dealt with the first ones.
     */
    private const MAX_UNDECIDED = 200;

    /** PHP does one thing at a time, so there is one entry that everything belongs to. */
    private static ?self $current = null;

    public readonly Step $root;

    private Step $now;

    /**
     * The query or email that is on its way. Laravel says when one starts and when it worked, but not when
     * it failed. Nothing else runs inside, so one that is still open when something else starts has failed.
     */
    private ?Step $call = null;

    /** @var list<class-string> the exceptions that such a call can fail with */
    private array $callFailures = [];

    /** @var list<array{Step, non-empty-list<Failure>}> */
    private array $undecided = [];

    private ?Outcome $outcome = null;

    /** What went wrong although the answer says that all is well, as in GraphQL. */
    private ?Failure $hidden = null;

    /** The app said what the request is, which tells more than its URL. */
    private bool $isDescribed = false;

    private int $sent = 0;

    private readonly int $processId;

    /** @param  array<string, string|int|float|bool>  $attributes */
    private function __construct(
        string $name,
        Layer $layer,
        string $native,
        array $attributes,
        Kind $kind,
        ?int $startedAt,
        public readonly string $traceId,
        public readonly ?string $parentId,
        private readonly Outbox $outbox,
        /** Such as the worker command that a job runs in. */
        private readonly ?self $around,
    ) {
        $this->processId = (int) getmypid();
        $this->root = Step::root($this, $name, $layer, $native, $attributes, $kind, $startedAt);
        $this->now = $this->root;
    }

    /**
     * Starts a request or job, which can go on with the trace of another service.
     *
     * @param  array<string, string|int|float|bool>  $attributes
     */
    public static function begin(
        string $name,
        Layer $layer,
        string $native,
        array $attributes,
        Kind $kind,
        Outbox $outbox,
        ?Parentage $parent = null,
        ?int $startedAt = null,
    ): self {
        Clock::adjust();

        return self::$current = new self(
            $name,
            $layer,
            $native,
            $attributes,
            $kind,
            $startedAt,
            $parent->traceId ?? bin2hex(random_bytes(16)),
            $parent?->spanId,
            $outbox,
            self::$current,
        );
    }

    public static function current(): ?self
    {
        return self::$current?->isInherited() === false ? self::$current : null;
    }

    /** Whether this process is a copy, made by `pcntl_fork` in the middle of it. The original goes on with it. */
    private function isInherited(): bool
    {
        return $this->processId !== getmypid();
    }

    /** The step that work belongs to at this moment. */
    public function now(): Step
    {
        return $this->now;
    }

    public function hasRoom(): bool
    {
        return $this->sent < self::MAX_STEPS;
    }

    public function isDecided(): bool
    {
        return $this->outcome !== null;
    }

    public function isDescribed(): bool
    {
        return $this->isDescribed;
    }

    /**
     * Says what the request or job is about, when its URL does not tell.
     *
     * @param  array<string, string|int>  $attributes
     */
    public function describe(string $name, array $attributes = []): void
    {
        $this->isDescribed = true;
        $this->root->rename($name);
        $this->root->describe($attributes);
    }

    /** Says why the request or job failed, although its answer looks fine. */
    public function fail(Throwable $thrown): void
    {
        $this->hidden ??= $this->failureOf($thrown);
    }

    public function hasFailed(): bool
    {
        return $this->hidden !== null;
    }

    public function enter(Step $step): void
    {
        $this->now = $step;
    }

    /** Ends what is still open inside a step that ends, because an exception went past it. */
    public function leave(Step $step, ?Failure $failure): void
    {
        if ($step === $this->call) {
            $this->call = null;

            return;
        }
        if ($this->isRunning($step)) {
            $this->returnTo($step, $failure);
            $this->now = $step->around ?? $step;
        }
    }

    /** Ends everything that is still open inside of a step that goes on. */
    public function returnTo(Step $step, ?Failure $failure): void
    {
        $this->loseCall();
        for ($open = $this->now; $open !== $step; $open = $open->around) {
            if ($open === null) {
                return;
            }
            if ($open->isOpen()) {
                $open->finish($failure);
            }
        }
        $this->now = $step;
    }

    /** A step that is aside was never entered, so it leaves the others as they are. */
    private function isRunning(Step $step): bool
    {
        for ($open = $this->now; $open !== null; $open = $open->around) {
            if ($open === $step) {
                return true;
            }
        }

        return false;
    }

    /** @param  class-string  ...$failures */
    public function openCall(Step $call, string ...$failures): void
    {
        $this->call = $call;
        $this->callFailures = array_values($failures);
    }

    /** Closes a call that failed without anyone telling what the exception was. */
    public function loseCall(): void
    {
        $lost = $this->call;
        if ($lost !== null) {
            $this->call = null;
            $lost->describe([Names::ERROR_TYPE => $this->callFailures[0]]);
            $lost->finish(null);
        }
    }

    /** Stops waiting for a call without ending it, because it has not really started. */
    public function forgetCall(): void
    {
        $this->call = null;
    }

    /**
     * What an exception is about, which can also tell why a call never ended.
     *
     * @param  string|null  $server  that the step wanted to reach
     */
    public function failureOf(Throwable $thrown, ?string $server = null): Failure
    {
        $call = $this->call;
        if ($call === null || ! Causes::hasOne(Causes::of($thrown), $this->callFailures)) {
            return Failure::of($thrown, $server);
        }
        $failure = Failure::of($thrown, $call->server());
        $this->call = null;
        $call->finish($failure);

        return $failure;
    }

    /** @param  non-empty-list<Failure>  $failures */
    public function whenDecided(Step $step, array $failures): void
    {
        foreach ($failures as $failure) {
            $failure->hasStep = true;
        }
        if ($this->outcome !== null) {
            self::settle($step, $failures, Outcome::Unknown);

            return;
        }
        $this->undecided[] = [$step, $failures];
        if (count($this->undecided) > self::MAX_UNDECIDED) {
            [$step, $failures] = array_shift($this->undecided);
            self::settle($step, $failures, Outcome::Succeeded);
        }
    }

    /** @param  non-empty-list<Failure>  $failures */
    private static function settle(Step $step, array $failures, Outcome $outcome): void
    {
        foreach ($failures as $failure) {
            $failure->record($step, $outcome);
        }
        $step->release();
    }

    /**
     * Ends the request or job, and decides about every exception inside it.
     * Steps can still follow, such as work that the app does after its answer.
     */
    public function decide(Outcome $outcome, ?int $at = null): void
    {
        if ($this->outcome !== null) {
            return;
        }
        $this->leave($this->root, null);
        $this->root->finish(null, $at);
        if ($this->hidden !== null && $outcome === Outcome::Succeeded) {
            $outcome = Outcome::Failed;
        }
        $this->outcome = $outcome;
        // The deepest step comes first, because it ended first
        foreach ($this->undecided as [$step, $failures]) {
            self::settle($step, $failures, $outcome);
        }
        $this->undecided = [];
        $this->hidden?->record($this->root, $outcome);
        if ($outcome === Outcome::Failed) {
            $this->root->markFailed();
        }
    }

    /** Nothing belongs to this any more. */
    public function close(): void
    {
        $this->loseCall();
        if (self::$current === $this) {
            self::$current = $this->around;
        }
    }

    public function send(Step $step): void
    {
        if (! $this->isInherited()) {
            $this->sent++;
            $this->outbox->addStep($step);
        }
    }
}
