<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;
use RuntimeException;

class AddTiming
{
    public function handle(Request $request, Closure $next): mixed
    {
        if ($request->query('fail') === 'before') {
            throw new RuntimeException('The clock is broken');
        }
        $response = $next($request);
        if ($request->query('fail') === 'after') {
            throw new RuntimeException('The clock stopped');
        }
        // What an app sees of its own middleware is the same with and without the SDK
        $response->headers->set('X-Middleware', implode(',', array_map(
            static fn (mixed $middleware) => is_string($middleware) ? class_basename($middleware) : 'function',
            Route::gatherRouteMiddleware($request->route()),
        )));
        usleep(2_000);

        return $response;
    }

    public function terminate(): void
    {
        logger('timed');
    }
}
