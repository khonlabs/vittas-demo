<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Web;

use Illuminate\Contracts\Foundation\Application;
use Illuminate\Contracts\View\Engine;
use Illuminate\View\Engines\CompilerEngine;
use Illuminate\View\Engines\EngineResolver;
use Throwable;
use Vitthas\Laravel\Internal\Core\Code;
use Vitthas\Laravel\Internal\Core\Layer;
use Vitthas\Laravel\Internal\Core\Safely;
use Vitthas\Laravel\Internal\Core\Step;

/**
 * Measures each Blade view around the engine that renders it, which is the one of Laravel or of Livewire.
 * A query that a view makes is found by its step.
 *
 * @mixin CompilerEngine
 */
final class TracedEngine implements Engine
{
    private const END = '/\.blade\.php$/D';

    /** @param  CompilerEngine  $engine  Laravel looks for it by this name when it explains an exception in a view */
    private function __construct(private readonly CompilerEngine $engine) {}

    public static function watch(Application $app): void
    {
        $wrap = Safely::listener(static function (EngineResolver $engines): void {
            $engine = $engines->resolve('blade');
            if ($engine instanceof CompilerEngine) {
                // Octane asks for a new one after each request
                $engines->register('blade', static fn () => new self(clone $engine));
            }
        });
        // Livewire puts its own engine there while the app starts. An app without views never needs one.
        $app->afterResolving('view.engine.resolver', static function (EngineResolver $engines) use ($app, $wrap): void {
            $app->booted(static fn () => $wrap($engines));
        });
    }

    public function get($path, array $data = [])
    {
        $step = Safely::run(static fn () => Step::start(
            'render '.self::nameOf((string) $path),
            Layer::Request,
            'Blade view',
            isLazy: true,
        ));
        try {
            $text = $this->engine->get($path, $data);
        } catch (Throwable $thrown) {
            Safely::run(static fn () => $step?->end($thrown));

            throw $thrown;
        }
        Safely::run(static fn () => $step?->end());

        return $text;
    }

    /** @param  array<mixed>  $arguments */
    public function __call(string $method, array $arguments): mixed
    {
        return $this->engine->{$method}(...$arguments);
    }

    /** Such as `orders.show`, which is what the code calls it. */
    private static function nameOf(string $path): string
    {
        $file = preg_replace(self::END, '', Code::relative($path));
        // Views of a package have a folder of their own
        $parts = explode('/views/', (string) $file);

        return str_replace('/', '.', (string) end($parts));
    }
}
