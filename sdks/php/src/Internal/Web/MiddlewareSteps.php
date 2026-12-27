<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Web;

use Closure;
use Illuminate\Foundation\Http\Kernel;
use Illuminate\Routing\Route;
use Illuminate\Routing\Router;
use Throwable;
use Vitthas\Laravel\Internal\Core\Entry;
use Vitthas\Laravel\Internal\Core\Safely;
use Vitthas\Laravel\Internal\Core\Step;

/**
 * Measures each middleware by putting a function before and after every one of them. The middleware itself
 * stays as it is, and the functions are gone from the list before the first one runs.
 *
 * A middleware has two steps: one until it calls `$next`, and one for what it does with the answer.
 */
final class MiddlewareSteps
{
    /** @var array<int, Step|null> the steps until each middleware calls `$next` */
    private array $before = [];

    /** The step of what a middleware does after `$next`. */
    private ?Step $after = null;

    /** What the controller, or the search for a route, runs inside of. */
    private ?Step $around = null;

    /** @param  list<mixed>  $middleware */
    private function __construct(
        private readonly array $middleware,
        private readonly MiddlewareNames $names,
    ) {}

    /** The middleware that every request passes through. */
    public static function watchGlobal(Kernel $kernel, MiddlewareNames $names): void
    {
        $own = array_values($kernel->getGlobalMiddleware());
        $steps = new self($own, $names);
        $kernel->setGlobalMiddleware($steps->mark(static fn () => $kernel->setGlobalMiddleware($own)));
    }

    /** The middleware of a route, which Laravel is about to run. */
    public static function watchRoute(Router $router, Route $route, MiddlewareNames $names): void
    {
        $own = $route->computedMiddleware;
        try {
            // Without groups and short names, and in the order in which they run
            $middleware = array_values($router->gatherRouteMiddleware($route));
            $computed = $route->computedMiddleware;
        } catch (Throwable) {
            // Laravel gets the same exception in a moment, unless it finds a list that is only half made
            $route->computedMiddleware = $own;

            return;
        }
        $steps = new self($middleware, $names);
        $route->computedMiddleware = $steps->mark(static function () use ($route, $computed): void {
            $route->computedMiddleware = $computed;
        });
    }

    /**
     * @param  Closure(): mixed  $restore
     * @return list<mixed>
     */
    private function mark(Closure $restore): array
    {
        $marked = [];
        foreach ([...$this->middleware, null] as $index => $middleware) {
            $marked[] = function (mixed $request, Closure $next) use ($index, $restore): mixed {
                if ($index === 0) {
                    $restore();
                }

                return $this->pass($index, $request, $next);
            };
            $marked[] = $middleware;
        }
        array_pop($marked);

        return $marked;
    }

    /** Runs between two middleware, on the way to the controller and on the way back. */
    private function pass(int $index, mixed $request, Closure $next): mixed
    {
        Safely::run(fn () => $this->enter($index));
        try {
            $response = $next($request);
        } catch (Throwable $thrown) {
            Safely::run(fn () => $this->leave($index, $thrown));

            throw $thrown;
        }
        // Laravel makes an answer of an exception as soon as a middleware throws it
        $thrown = is_object($response) ? $response->exception ?? null : null;
        Safely::run(fn () => $this->leave($index, $thrown instanceof Throwable ? $thrown : null));

        return $response;
    }

    private function enter(int $index): void
    {
        if ($index > 0) {
            ($this->before[$index - 1] ?? null)?->end();
        }
        if ($index < count($this->middleware)) {
            $this->before[$index] = $this->names->start($this->middleware[$index]);
        } else {
            $this->around = Entry::current()?->now();
        }
    }

    private function leave(int $index, ?Throwable $thrown): void
    {
        $entry = Entry::current();
        if ($entry === null) {
            return;
        }
        $failure = $thrown === null ? null : $entry->failureOf($thrown);
        // Who passes on an exception from further inside did nothing wrong
        $isNew = $failure !== null && ! $failure->hasStep;
        $inner = $this->before[$index] ?? null;
        if ($inner !== null && $inner->isOpen()) {
            // It never called `$next`, so the answer is its own
            $inner->keep();
            $inner->end($thrown);
        } elseif ($index < count($this->middleware)) {
            $this->after?->end($isNew ? $thrown : null);
        } elseif ($this->around !== null) {
            $entry->returnTo($this->around, $isNew ? $failure : null);
            // Whatever was still open has it now
            if ($failure !== null && ! $failure->hasStep) {
                // Such as an address that no route has
                $this->around->report($failure);
            }
        }
        $this->after = isset($this->middleware[$index - 1])
            ? $this->names->start($this->middleware[$index - 1], isAfter: true)
            : null;
    }
}
