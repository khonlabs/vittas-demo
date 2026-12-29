<?php

namespace App\Providers;

use App\Http\Middleware\AddHeader;
use App\Http\Middleware\TurnAway;
use App\Models\Order;
use Illuminate\Contracts\Http\Kernel;
use Illuminate\Mail\Events\MessageSending;
use Illuminate\Routing\Events\RouteMatched;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Route;
use Illuminate\Support\ServiceProvider;
use Vittas\Laravel\Vittas;

class AppServiceProvider extends ServiceProvider
{
    public function boot(): void
    {
        Vittas::gauge('orders.waiting', static fn () => 7, '{order}');
        // Such as an address that does not want any more
        Event::listen(fn (MessageSending $event) => $event->message->getTo()[0]->getAddress() === 'nobody@example.com' ? false : null);
        if (getenv('IS_UNUSUAL')) {
            $this->behaveUnusually();
        }
    }

    /** What packages do while and after everything has started, and what an app does while an email is on its way. */
    private function behaveUnusually(): void
    {
        Route::pushMiddlewareToGroup('api', AddHeader::class.':X-Group');
        Route::aliasMiddleware('user', TurnAway::class);
        $request = $this->app->make('request');
        if ($request->server->get('REQUEST_URI') === '/edge/old-address') {
            $request->server->set('REQUEST_URI', '/edge/late');
        }
        $this->app->booted(function (): void {
            $this->app->make(Kernel::class)->pushMiddleware(AddHeader::class.':X-Pushed');
            Event::listen(function (RouteMatched $event): void {
                if ($event->route->uri() === 'edge/late') {
                    $event->route->middleware(AddHeader::class.':X-Late');
                }
            });
        });
        Event::listen(function (MessageSending $event): bool {
            Order::count();

            return true;
        });
    }
}
