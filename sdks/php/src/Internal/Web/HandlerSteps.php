<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Web;

use Illuminate\Contracts\Validation\ValidatesWhenResolved;
use Illuminate\Routing\Route;
use ReflectionFunctionAbstract;
use ReflectionNamedType;
use Throwable;
use Vittas\Laravel\Internal\Core\Code;
use Vittas\Laravel\Internal\Core\Layer;
use Vittas\Laravel\Internal\Core\Names;
use Vittas\Laravel\Internal\Core\Step;

/**
 * Measures how Laravel runs the function of a route. First it makes the arguments, and a `FormRequest`
 * among them checks what the user sent. Then the function runs, and Laravel makes an answer of its result.
 *
 * It is told about each of these and never calls anything itself, so it adds no line to the stack of an exception.
 */
final class HandlerSteps
{
    private ?Step $step = null;

    private function __construct(
        private readonly string $name,
        private readonly string $module,
    ) {}

    public static function ofController(object $controller, string $method): self
    {
        $class = $controller::class;
        $name = Code::nameOf($class);

        return new self($method === '__invoke' ? $name : "{$name}@{$method}", Code::isOfApp($class) ? Code::moduleOf($class) : '');
    }

    /** A function in the file of routes has no name, so it goes by its route. */
    public static function ofRoute(Route $route): self
    {
        $method = $route->methods()[0];
        // Laravel makes a route for the answer to OPTIONS, with the real address instead of a pattern
        $name = $method === 'OPTIONS' ? $method : "{$method} /".ltrim($route->uri(), '/');

        return new self($name, '');
    }

    public function resolve(ReflectionFunctionAbstract $function): void
    {
        $request = self::requestOf($function);
        $this->step = Step::start(
            $request === null ? 'resolve the arguments' : Code::nameOf($request),
            Layer::Pipe,
            'FormRequest',
            $request === null || ! Code::isOfApp($request) ? [] : [Names::MODULE => Code::moduleOf($request)],
            isLazy: $request === null,
        );
    }

    public function begin(): void
    {
        $this->step?->end();
        $this->step = Step::start(
            $this->name,
            Layer::Handler,
            'controller action',
            $this->module === '' ? [] : [Names::MODULE => $this->module],
        );
    }

    public function fail(Throwable $thrown): void
    {
        $this->step?->end($thrown);
    }

    public function end(): void
    {
        $this->step?->end();
        // Goes on until the first middleware gets the answer
        Step::start('make the response', Layer::Request, 'Responsable', isLazy: true);
    }

    /** @return class-string|null */
    private static function requestOf(ReflectionFunctionAbstract $function): ?string
    {
        foreach ($function->getParameters() as $parameter) {
            $type = $parameter->getType();
            if ($type instanceof ReflectionNamedType && is_subclass_of($type->getName(), ValidatesWhenResolved::class)) {
                return $type->getName();
            }
        }

        return null;
    }
}
