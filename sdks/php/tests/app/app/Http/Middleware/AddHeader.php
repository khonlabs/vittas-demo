<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;

/** Is added to a list of middleware at an unusual moment, and tells whether both of its methods were called. */
class AddHeader
{
    public function handle(Request $request, Closure $next, string $name = 'X-Added'): mixed
    {
        $response = $next($request);
        $response->headers->set($name, 'yes');

        return $response;
    }

    public function terminate(): void
    {
        file_put_contents(storage_path('terminated'), "yes\n", FILE_APPEND);
    }
}
