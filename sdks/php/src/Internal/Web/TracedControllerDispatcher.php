<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Web;

use Illuminate\Routing\ControllerDispatcher;
use Illuminate\Routing\Route;
use ReflectionMethod;
use Throwable;
use Vittas\Laravel\Internal\Core\Safely;

/** Runs the method of a controller as Laravel does, and measures it. */
final class TracedControllerDispatcher extends ControllerDispatcher
{
    /** Of the method whose arguments come next. */
    private ?HandlerSteps $steps = null;

    public function dispatch(Route $route, $controller, $method)
    {
        $steps = $this->steps = Safely::run(static fn () => HandlerSteps::ofController($controller, $method));
        try {
            $result = parent::dispatch($route, $controller, $method);
        } catch (Throwable $thrown) {
            Safely::run(static fn () => $steps?->fail($thrown));

            throw $thrown;
        }
        Safely::run(static fn () => $steps?->end());

        return $result;
    }

    protected function resolveParameters(Route $route, $controller, $method)
    {
        [$steps, $this->steps] = [$this->steps, null];
        Safely::run(static function () use ($steps, $controller, $method): void {
            // A controller can also answer with `__call`
            if (method_exists($controller, $method)) {
                $steps?->resolve(new ReflectionMethod($controller, $method));
            }
        });
        $arguments = parent::resolveParameters($route, $controller, $method);
        Safely::run(static fn () => $steps?->begin());

        return $arguments;
    }
}
