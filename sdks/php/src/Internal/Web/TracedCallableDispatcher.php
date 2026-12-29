<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Web;

use Illuminate\Routing\CallableDispatcher;
use Illuminate\Routing\Route;
use ReflectionFunction;
use Throwable;
use Vittas\Laravel\Internal\Core\Safely;

/** Runs a function in the file of routes as Laravel does, and measures it. */
final class TracedCallableDispatcher extends CallableDispatcher
{
    /** Of the function whose arguments come next. */
    private ?HandlerSteps $steps = null;

    public function dispatch(Route $route, $callable)
    {
        $steps = $this->steps = Safely::run(static fn () => HandlerSteps::ofRoute($route));
        try {
            $result = parent::dispatch($route, $callable);
        } catch (Throwable $thrown) {
            Safely::run(static fn () => $steps?->fail($thrown));

            throw $thrown;
        }
        Safely::run(static fn () => $steps?->end());

        return $result;
    }

    protected function resolveParameters(Route $route, $callable)
    {
        [$steps, $this->steps] = [$this->steps, null];
        Safely::run(static fn () => $steps?->resolve(new ReflectionFunction($callable(...))));
        $arguments = parent::resolveParameters($route, $callable);
        Safely::run(static fn () => $steps?->begin());

        return $arguments;
    }
}
