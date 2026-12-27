<?php

namespace App\Providers;

use Illuminate\Support\ServiceProvider;
use Vitthas\Laravel\Vitthas;

class AppServiceProvider extends ServiceProvider
{
    public function boot(): void
    {
        Vitthas::gauge('orders.waiting', static fn () => 7, '{order}');
    }
}
