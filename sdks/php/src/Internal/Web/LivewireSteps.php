<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Web;

use Closure;
use Illuminate\Contracts\Foundation\Application;
use Livewire\Component;
use Vittas\Laravel\Internal\Core\Code;
use Vittas\Laravel\Internal\Core\Entry;
use Vittas\Laravel\Internal\Core\Layer;
use Vittas\Laravel\Internal\Core\Names;
use Vittas\Laravel\Internal\Core\Safely;
use Vittas\Laravel\Internal\Core\Step;

/**
 * The components of Livewire. Every click goes to the same address, so such a request is known by
 * the component and the method that it calls, as in `livewire:cart.checkout`.
 */
final class LivewireSteps
{
    private const ON = 'Livewire\on';

    public static function watch(Application $app): void
    {
        $app->booted(Safely::listener(static function (): void {
            if (! function_exists(self::ON)) {
                return;
            }
            (self::ON)('request', self::listener(static function (array $components): null {
                Entry::current()?->describe('livewire');

                return null;
            }));
            (self::ON)('hydrate', self::listener(static function (Component $component): null {
                self::describe($component->getName());

                return null;
            }));
            (self::ON)('mount', self::listener(
                static fn (Component $component) => self::start($component, 'mount', isLazy: true),
            ));
            (self::ON)('call', self::listener(static function (Component $component, string $method): ?Step {
                // The name comes from the browser, which can send anything
                if (! method_exists($component, $method)) {
                    return null;
                }
                self::describe("{$component->getName()}.{$method}");

                return self::start($component, $method);
            }));
            (self::ON)('render', self::listener(
                static fn (Component $component) => self::start($component, 'render', isLazy: true),
            ));
        }));
    }

    /**
     * Livewire calls what a listener gives back when the work is done.
     *
     * @param  Closure  $begin  gives a step, or nothing
     */
    private static function listener(Closure $begin): Closure
    {
        return static function (mixed ...$arguments) use ($begin): ?Closure {
            $step = Safely::run(static fn () => $begin(...$arguments));

            return $step === null ? null : static function () use ($step): void {
                Safely::run(static fn () => $step->end());
            };
        };
    }

    private static function describe(string $route): void
    {
        $entry = Entry::current();
        if ($entry?->root->attribute(Names::ROUTE) === null || ! str_contains((string) $entry->root->attribute(Names::ROUTE), '.')) {
            $entry?->describe("POST livewire:{$route}", [Names::ROUTE => "livewire:{$route}"]);
        }
    }

    private static function start(Component $component, string $method, bool $isLazy = false): ?Step
    {
        $class = $component::class;
        $isNamed = ! str_contains($class, '@anonymous') && Code::isOfApp($class);

        return Step::start(
            "{$component->getName()}.{$method}",
            Layer::Handler,
            'Livewire component',
            $isNamed ? [Names::MODULE => Code::moduleOf($class)] : [],
            isLazy: $isLazy,
        );
    }
}
