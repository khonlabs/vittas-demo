<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Web;

use Illuminate\Routing\ControllerDispatcher;
use Illuminate\Routing\Route;
use ReflectionMethod;

/** Runs the method of a controller as Laravel does, and measures it. */
final class TracedControllerDispatcher extends ControllerDispatcher
{
    private ?HandlerSteps $steps = null;

    public function dispatch(Route $route, $controller, $method)
    {
        return HandlerSteps::ofController($controller, $method)->run(function (HandlerSteps $steps) use ($route, $controller, $method) {
            $this->steps = $steps;

            return parent::dispatch($route, $controller, $method);
        });
    }

    protected function resolveParameters(Route $route, $controller, $method)
    {
        $resolve = fn () => parent::resolveParameters($route, $controller, $method);

        return $this->steps !== null && method_exists($controller, $method)
            ? $this->steps->resolve(new ReflectionMethod($controller, $method), $resolve)
            : $resolve();
    }
}
