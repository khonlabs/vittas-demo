<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Web;

use Closure;
use Illuminate\Foundation\Http\Kernel;
use Illuminate\Routing\Route;
use Illuminate\Routing\Router;
use ReflectionProperty;
use Throwable;
use Vittas\Laravel\Internal\Core\Entry;
use Vittas\Laravel\Internal\Core\Safely;
use Vittas\Laravel\Internal\Core\Step;
use WeakMap;

/**
 * Measures each middleware by putting a function before and after every one of them. The middleware itself
 * stays as it is, and the functions are gone from the list before the first one runs.
 *
 * A middleware has two steps: one until it calls `$next`, and one for what it does with the answer.
 */
final class MiddlewareSteps
{
    /** @var WeakMap<Closure, true>|null the functions that are not from the app */
    private static ?WeakMap $own = null;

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
        $steps = new self(self::withoutOwn($kernel->getGlobalMiddleware()), $names);
        // The app can have added some in the meantime, and Laravel looks at the list again after the answer
        self::replaceGlobal($kernel, $steps->mark(
            static fn () => self::replaceGlobal($kernel, self::withoutOwn($kernel->getGlobalMiddleware())),
        ));
    }

    /**
     * `setGlobalMiddleware()` also gives the router the groups and short names of the kernel again, which throws away
     * what packages told the router itself, such as a guard of their own.
     *
     * @param  list<mixed>  $middleware
     */
    private static function replaceGlobal(Kernel $kernel, array $middleware): void
    {
        (new ReflectionProperty(Kernel::class, 'middleware'))->setValue($kernel, $middleware);
    }

    /**
     * The middleware of a route, which Laravel is about to run.
     *
     * @return Throwable|null of the app, such as from the constructor of a controller. Laravel would come to the
     *                        same one in a moment, after it has made the controller once more
     */
    public static function watchRoute(Router $router, Route $route, MiddlewareNames $names): ?Throwable
    {
        $known = $route->computedMiddleware;
        if (is_array($known) && self::withoutOwn($known) !== array_values($known)) {
            // From a request that ended before its first middleware. Octane keeps the route.
            $route->computedMiddleware = null;
        }
        try {
            // Without groups and short names, and in the order in which they run
            $middleware = array_values($router->gatherRouteMiddleware($route));
            $computed = $route->computedMiddleware;
        } catch (Throwable $thrown) {
            return $thrown;
        }
        $steps = new self($middleware, $names);
        $route->computedMiddleware = $steps->mark(static function () use ($route, $computed): void {
            $route->computedMiddleware = $computed;
        });

        return null;
    }

    /**
     * @param  array<mixed>  $middleware
     * @return list<mixed>
     */
    private static function withoutOwn(array $middleware): array
    {
        return array_values(array_filter(
            $middleware,
            static fn (mixed $one) => ! $one instanceof Closure || ! isset(self::$own[$one]),
        ));
    }

    /**
     * @param  Closure(): mixed  $restore
     * @return list<mixed>
     */
    private function mark(Closure $restore): array
    {
        self::$own ??= new WeakMap;
        $marked = [];
        foreach ([...$this->middleware, null] as $index => $middleware) {
            $marked[] = $function = $this->between($index, $index === 0 ? $restore : null);
            self::$own[$function] = true;
            $marked[] = $middleware;
        }
        array_pop($marked);

        return $marked;
    }

    /** Runs between two middleware, on the way to the controller and on the way back. */
    private function between(int $index, ?Closure $restore): Closure
    {
        return function (mixed $request, Closure $next) use ($index, $restore): mixed {
            Safely::run(function () use ($index, $restore): void {
                $restore === null || $restore();
                $this->enter($index);
            });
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
        };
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
