<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;

class Maintenance
{
    public function handle(Request $request, Closure $next): mixed
    {
        return $request->hasHeader('X-Closed') ? response('closed', 503) : $next($request);
    }
}
