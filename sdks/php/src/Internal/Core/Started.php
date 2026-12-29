<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Core;

use Closure;
use Illuminate\Contracts\Foundation\Application;
use Illuminate\Foundation\Bootstrap\BootProviders;

final class Started
{
    /**
     * Runs after all providers and what they left for later. A package can still add middleware or a listener there,
     * and for some of those the SDK has to come last.
     *
     * @param  Closure(): void  $work
     */
    public static function then(Application $app, Closure $work): void
    {
        $app->make('events')->listen('bootstrapped: '.BootProviders::class, Safely::listener($work));
    }
}
