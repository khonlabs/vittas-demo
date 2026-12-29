<?php

namespace App\Http\Controllers;

use Illuminate\Routing\Controller;

/** Turns everyone away before Laravel knows its middleware. */
class ClosedController extends Controller
{
    public function __construct()
    {
        file_put_contents(storage_path('opened'), 'once ', FILE_APPEND);
        abort(403, 'We are closed');
    }

    public function show(): string
    {
        return 'never';
    }
}
