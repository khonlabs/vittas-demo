<?php

namespace App\Providers;

use App\Http\Middleware\AddHeader;
use App\Models\Order;
use Illuminate\Contracts\Http\Kernel;
use Illuminate\Mail\Events\MessageSending;
use Illuminate\Routing\Events\RouteMatched;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\ServiceProvider;
use Vittas\Laravel\Vittas;

class AppServiceProvider extends ServiceProvider
{
    public function boot(): void
    {
        Vittas::gauge('orders.waiting', static fn () => 7, '{order}');
        if (getenv('IS_UNUSUAL')) {
            $this->behaveUnusually();
        }
    }

    /** What packages do after everything has started, and what an app does while an email is on its way. */
    private function behaveUnusually(): void
    {
        $this->app->booted(function (): void {
            $this->app->make(Kernel::class)->pushMiddleware(AddHeader::class.':X-Pushed');
            Event::listen(function (RouteMatched $event): void {
                if ($event->route->uri() === 'edge/late') {
                    $event->route->middleware(AddHeader::class.':X-Late');
                }
            });
        });
        Event::listen(function (MessageSending $event): void {
            Order::count();
        });
    }
}
