<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

class RequireUser
{
    public function handle(Request $request, Closure $next): Response
    {
        usleep(2_000);

        return $next($request);
    }
}
