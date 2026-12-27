<?php

namespace App\Providers;

use Illuminate\Support\ServiceProvider;
use Vittas\Laravel\Vittas;

class AppServiceProvider extends ServiceProvider
{
    public function boot(): void
    {
        Vittas::gauge('orders.waiting', static fn () => 7, '{order}');
    }
}
