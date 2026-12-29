<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Core;

use Throwable;

/**
 * Queries, emails and jobs that are on their way. Laravel says when one starts and when it worked, but not when it
 * failed. So one that is still open when the step around it ends has failed. Until then, nobody knows whether the
 * next one runs inside of it, such as a query that the app puts in front of every other.
 */
final class Calls
{
    /** An app that catches the errors of a loop would otherwise keep all of them. */
    private const MAX_OPEN = 16;

    /**
     * @var list<array{Step, string, class-string, int|null}> the innermost last, each with its kind, with what it can
     *                                                        fail with, and with when something else started
     */
    private array $open = [];

    /**
     * @param  string  $kind  An exception ends no more than one of each
     * @param  class-string  $failure  the exception that it can fail with
     */
    public function open(string $kind, Step $call, string $failure): void
    {
        if (count($this->open) === self::MAX_OPEN) {
            self::lose(array_shift($this->open));
        }
        $this->open[] = [$call, $kind, $failure, null];
    }

    /** Something else starts, either because the last call failed or as a part of it. */
    public function pass(): void
    {
        foreach ($this->open as $index => $call) {
            $this->open[$index][3] ??= Clock::now();
        }
    }

    /** Stops waiting for a call, which ends by itself or has not really started. */
    public function forget(Step $step): bool
    {
        $others = array_filter($this->open, static fn (array $call) => $call[0] !== $step);
        $isKnown = count($others) < count($this->open);
        $this->open = array_values($others);

        return $isKnown;
    }

    /** A step ends, or goes on without what was open inside. */
    public function leave(Step $around): void
    {
        $calls = $this->open;
        $this->open = [];
        foreach ($calls as $call) {
            if ($call[0]->depth > $around->depth) {
                self::lose($call);
            } else {
                $this->open[] = $call;
            }
        }
    }

    /**
     * Takes the calls that an exception can have ended, the innermost first.
     *
     * @return list<Step>
     */
    public function takeFailed(Throwable $thrown): array
    {
        if ($this->open === []) {
            return [];
        }
        $chain = Causes::of($thrown);
        $failed = [];
        foreach (array_reverse($this->open) as [$step, $kind, $failure]) {
            if (! isset($failed[$kind]) && Causes::hasOne($chain, $failure)) {
                $failed[$kind] = $step;
            }
        }
        foreach ($failed as $step) {
            $this->forget($step);
        }

        return array_values($failed);
    }

    /**
     * Ends a call that failed without anyone telling what the exception was, because the app caught it.
     *
     * @param  array{Step, string, class-string, int|null}  $call
     */
    private static function lose(array $call): void
    {
        [$step, , $failure, $passedAt] = $call;
        $step->describe([Names::ERROR_TYPE => $failure]);
        $step->markFailed();
        $step->finish(null, $passedAt);
    }
}
