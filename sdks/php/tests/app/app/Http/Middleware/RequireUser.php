<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Http\Response;

class RequireUser
{
    public function handle(Request $request, Closure $next, string $role = 'any'): mixed
    {
        return $request->hasHeader('X-User') ? $next($request) : new Response("no {$role}", 401);
    }
}
