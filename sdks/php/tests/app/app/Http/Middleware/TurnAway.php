<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;

/** A guard that a package puts in the place of the one of the app. */
class TurnAway
{
    public function handle(Request $request, Closure $next): mixed
    {
        abort(403, 'Not today');
    }
}
