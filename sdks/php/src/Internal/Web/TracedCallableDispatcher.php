<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Web;

use Illuminate\Routing\CallableDispatcher;
use Illuminate\Routing\Route;
use ReflectionFunction;

/** Runs a function in the file of routes as Laravel does, and measures it. */
final class TracedCallableDispatcher extends CallableDispatcher
{
    private ?HandlerSteps $steps = null;

    public function dispatch(Route $route, $callable)
    {
        return HandlerSteps::ofRoute($route)->run(function (HandlerSteps $steps) use ($route, $callable) {
            $this->steps = $steps;

            return parent::dispatch($route, $callable);
        });
    }

    protected function resolveParameters(Route $route, $callable)
    {
        $resolve = fn () => parent::resolveParameters($route, $callable);

        return $this->steps === null ? $resolve() : $this->steps->resolve(new ReflectionFunction($callable(...)), $resolve);
    }
}
