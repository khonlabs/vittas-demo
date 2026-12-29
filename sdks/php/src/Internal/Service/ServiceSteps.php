<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Service;

use Illuminate\Console\Command;
use Illuminate\Contracts\Foundation\Application;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Foundation\Exceptions\Handler;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;
use Illuminate\Routing\Controller;
use Illuminate\Support\ServiceProvider;
use ReflectionClass;
use ReflectionMethod;
use Throwable;
use Vittas\Laravel\Internal\Core\Code;
use Vittas\Laravel\Internal\Core\Layer;
use Vittas\Laravel\Internal\Core\Names;
use Vittas\Laravel\Internal\Core\Safely;
use Vittas\Laravel\Internal\Core\Step;

/**
 * Measures the public methods of the app's own classes that Laravel makes, such as `OrderService`.
 *
 * PHP can't change a method while it runs, except with the extension `opentelemetry`. Without it, a class that
 * stands in for the service would be the only way, and that breaks `final` classes and calls to itself.
 */
final class ServiceSteps
{
    private const HOOK = 'OpenTelemetry\Instrumentation\hook';

    /** These have steps of their own, or are data and do no work. */
    private const OTHERS = [
        Command::class, Controller::class, Handler::class, JsonResource::class, Model::class, Request::class,
        ServiceProvider::class, ShouldQueue::class, 'Livewire\Component',
    ];

    /** @var array<string, true> classes and methods */
    private static array $seen = [];

    public static function watch(Application $app): void
    {
        if (! function_exists(self::HOOK)) {
            return;
        }
        $app->afterResolving(static function (mixed $object): void {
            if (is_object($object) && ! isset(self::$seen[$object::class])) {
                self::$seen[$object::class] = true;
                Safely::run(static fn () => self::hookInto($object::class));
            }
        });
    }

    /** @param  class-string  $class */
    private static function hookInto(string $class): void
    {
        if (! Code::isOfApp($class) || self::isOther($class)) {
            return;
        }
        foreach ((new ReflectionClass($class))->getMethods(ReflectionMethod::IS_PUBLIC) as $method) {
            $declaring = $method->getDeclaringClass()->getName();
            // A generator runs while someone reads from it, long after the method has returned
            $name = $declaring.'::'.$method->getName();
            // PHP calls those with two underscores by itself, also many times for one line of code
            $isMagic = str_starts_with($method->getName(), '__') && $method->getName() !== '__invoke';
            $isWork = ! $isMagic && ! $method->isGenerator() && Code::isOfApp($declaring);
            if ($isWork && ! isset(self::$seen[$name])) {
                self::$seen[$name] = true;
                self::hook($declaring, $method->getName());
            }
        }
    }

    /** @param  class-string  $class */
    private static function isOther(string $class): bool
    {
        foreach (self::OTHERS as $other) {
            if (is_a($class, $other, true)) {
                return true;
            }
        }

        // These need no class or interface of Laravel, so only the folder tells
        return preg_match('/\\\\(?:Middleware|Controllers)\\\\/', $class) === 1;
    }

    /** @param  class-string  $class */
    private static function hook(string $class, string $method): void
    {
        $name = Code::nameOf($class).'.'.$method;
        $module = Code::moduleOf($class);
        $attributes = $module === '' ? [] : [Names::MODULE => $module];
        /** @var list<Step|null> $steps a method can call itself */
        $steps = [];
        (self::HOOK)(
            $class,
            $method,
            static function () use (&$steps, $name, $attributes): void {
                $steps[] = Safely::run(static fn () => Step::start(
                    $name,
                    Layer::Provider,
                    'service class',
                    $attributes,
                    isLazy: true,
                ));
            },
            static function (mixed $object, array $arguments, mixed $result, ?Throwable $thrown) use (&$steps): void {
                $step = array_pop($steps);
                Safely::run(static fn () => $step?->end($thrown));
            },
        );
    }
}
