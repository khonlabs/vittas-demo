<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Web;

use Illuminate\Routing\Middleware\SubstituteBindings;
use Vittas\Laravel\Internal\Core\Code;
use Vittas\Laravel\Internal\Core\Layer;
use Vittas\Laravel\Internal\Core\Names;
use Vittas\Laravel\Internal\Core\Step;
use Vittas\Laravel\Internal\Send\Settings;

/**
 * Describes the middleware that a request passes through.
 *
 * Laravel uses the same kind of class for everything, and does not say which one checks permissions,
 * so the name decides. A wrong guess can be corrected with `layers` in `config/vittas.php`.
 */
final class MiddlewareNames
{
    private const GUARD = '/(?i:auth|guard|permission|jwt|csrf|acl|rbac|role|forgery|signature)|^(?:Require|Ensure|Verify|Check|Only|Protect|Restrict)(?=[A-Z])/';

    private const PIPE = '/valid|schema|parse|sanitiz|trim|convert/i';

    public function __construct(private readonly Settings $settings) {}

    /** @var array<string, array{string, Layer, array<string, string>, bool}> what was found out about each one that has a name */
    private array $known = [];

    /** Starts the step of one middleware, which Laravel gives as `Authenticate:sanctum`, an object or a function. */
    public function start(mixed $middleware, bool $isAfter = false): ?Step
    {
        [$name, $layer, $attributes, $isOfApp] = is_string($middleware)
            ? $this->known[$middleware] ??= $this->describe($middleware)
            : $this->describe($middleware);

        return Step::start(
            $isAfter ? "{$name} after next()" : $name,
            $layer,
            $layer === Layer::Guard ? 'auth middleware' : 'middleware',
            $attributes,
            isLazy: $isAfter || ! $isOfApp,
        );
    }

    /** @return array{string, Layer, array<string, string>, bool} */
    private function describe(mixed $middleware): array
    {
        [$class, $name] = self::read($middleware);
        // Everything that comes with Laravel is there in every app, and does nothing for most requests
        $isOfApp = $class === null || Code::isOfApp($class);
        $module = $class !== null && $isOfApp ? Code::moduleOf($class) : '';

        return [
            $name,
            $this->layerOf($class, explode(':', $name)[0]),
            $module === '' ? [] : [Names::MODULE => $module],
            $isOfApp,
        ];
    }

    /** @return array{class-string|null, string} */
    private static function read(mixed $middleware): array
    {
        if (is_object($middleware) && ! $middleware instanceof \Closure) {
            return [$middleware::class, Code::nameOf($middleware::class)];
        }
        if (! is_string($middleware)) {
            return [null, 'anonymous middleware'];
        }
        [$class, $arguments] = explode(':', $middleware, 2) + [1 => ''];
        if (! class_exists($class)) {
            return [null, $middleware];
        }

        // The arguments are written in the code of the app, as in `throttle:60,1`
        return [$class, Code::nameOf($class).($arguments === '' ? '' : ":{$arguments}")];
    }

    private function layerOf(?string $class, string $name): Layer
    {
        return match (true) {
            ($declared = $this->settings->layerOf($name)) !== null => $declared,
            // Reads the models that the route names
            $class === SubstituteBindings::class => Layer::Pipe,
            preg_match(self::GUARD, $name) === 1 => Layer::Guard,
            preg_match(self::PIPE, $name) === 1 => Layer::Pipe,
            default => Layer::Middleware,
        };
    }
}
