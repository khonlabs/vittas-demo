<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Core;

use Throwable;

/**
 * Queries, emails and jobs that are on their way. Laravel says when one starts and when it worked, but not when it
 * failed. So one that is still open when the next of its kind starts, or when the step around it ends, has failed.
 */
final class Calls
{
    /** @var array<string, array{Step, class-string, int|null}> by kind, with what it can fail with and when something else started */
    private array $open = [];

    /**
     * @param  string  $kind  of which there is only one at a time
     * @param  class-string  $failure  the exception that it can fail with
     */
    public function open(string $kind, Step $call, string $failure): void
    {
        if (isset($this->open[$kind]) && $this->open[$kind][0] !== $call) {
            $this->lose($kind);
        }
        $this->open[$kind] = [$call, $failure, null];
    }

    /** Something else starts. It can be a part of the call, such as a query of a listener that keeps every email. */
    public function pass(): void
    {
        foreach ($this->open as $kind => [, , $passedAt]) {
            $this->open[$kind][2] = $passedAt ?? Clock::now();
        }
    }

    /** Stops waiting for a call, which ends by itself or has not really started. */
    public function forget(Step $call): bool
    {
        foreach ($this->open as $kind => [$step]) {
            if ($step === $call) {
                unset($this->open[$kind]);

                return true;
            }
        }

        return false;
    }

    /** A step ends, or goes on without what was open inside. */
    public function leave(Step $around): void
    {
        foreach ($this->open as $kind => [$call]) {
            if ($call->depth > $around->depth) {
                $this->lose($kind);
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
        foreach (array_reverse($this->open) as $kind => [$call, $failure]) {
            if (Causes::hasOne($chain, $failure)) {
                unset($this->open[$kind]);
                $failed[] = $call;
            }
        }

        return $failed;
    }

    /** Ends a call that failed without anyone telling what the exception was. */
    private function lose(string $kind): void
    {
        [$call, $failure, $passedAt] = $this->open[$kind];
        unset($this->open[$kind]);
        $call->describe([Names::ERROR_TYPE => $failure]);
        $call->finish(null, $passedAt);
    }
}
