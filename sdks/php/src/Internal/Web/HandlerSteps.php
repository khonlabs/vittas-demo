<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Web;

use Closure;
use Illuminate\Contracts\Validation\ValidatesWhenResolved;
use Illuminate\Routing\Route;
use ReflectionFunctionAbstract;
use ReflectionNamedType;
use Throwable;
use Vitthas\Laravel\Internal\Core\Code;
use Vitthas\Laravel\Internal\Core\Layer;
use Vitthas\Laravel\Internal\Core\Names;
use Vitthas\Laravel\Internal\Core\Safely;
use Vitthas\Laravel\Internal\Core\Step;

/**
 * Measures how Laravel runs the function of a route. First it makes the arguments, and a `FormRequest`
 * among them checks what the user sent. Then the function runs, and Laravel makes an answer of its result.
 */
final class HandlerSteps
{
    private ?Step $step = null;

    private function __construct(
        private readonly string $name,
        private readonly string $module,
    ) {}

    /** @param  object  $controller */
    public static function ofController(mixed $controller, string $method): self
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

    /**
     * @param  Closure(self): mixed  $dispatch
     */
    public function run(Closure $dispatch): mixed
    {
        try {
            $result = $dispatch($this);
        } catch (Throwable $thrown) {
            Safely::run(fn () => $this->step?->end($thrown));

            throw $thrown;
        }
        Safely::run(function (): void {
            $this->step?->end();
            // Until the first middleware gets the answer
            $this->step = Step::start('make the response', Layer::Request, 'Responsable', isLazy: true);
        });

        return $result;
    }

    /**
     * @param  Closure(): array<mixed>  $resolve
     * @return array<mixed>
     */
    public function resolve(ReflectionFunctionAbstract $function, Closure $resolve): array
    {
        Safely::run(function () use ($function): void {
            $request = self::requestOf($function);
            $this->step = Step::start(
                $request === null ? 'resolve the arguments' : Code::nameOf($request),
                Layer::Pipe,
                'FormRequest',
                $request === null || ! Code::isOfApp($request) ? [] : [Names::MODULE => Code::moduleOf($request)],
                isLazy: $request === null,
            );
        });
        $arguments = $resolve();
        Safely::run(function (): void {
            $this->step?->end();
            $this->step = Step::start(
                $this->name,
                Layer::Handler,
                'controller action',
                $this->module === '' ? [] : [Names::MODULE => $this->module],
            );
        });

        return $arguments;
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
