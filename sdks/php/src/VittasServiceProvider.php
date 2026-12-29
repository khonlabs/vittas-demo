<?php

declare(strict_types=1);

namespace Vittas\Laravel;

use Illuminate\Support\ServiceProvider;
use Vittas\Laravel\Internal\Core\Memory;
use Vittas\Laravel\Internal\Core\Reports;
use Vittas\Laravel\Internal\Core\Safely;
use Vittas\Laravel\Internal\Database\QuerySteps;
use Vittas\Laravel\Internal\Database\RedisSteps;
use Vittas\Laravel\Internal\Logs\LogLines;
use Vittas\Laravel\Internal\Outgoing\HttpSteps;
use Vittas\Laravel\Internal\Outgoing\MailSteps;
use Vittas\Laravel\Internal\Send\Sdk;
use Vittas\Laravel\Internal\Send\Signal;
use Vittas\Laravel\Internal\Service\ServiceSteps;
use Vittas\Laravel\Internal\Web\GraphQlSteps;
use Vittas\Laravel\Internal\Web\LivewireSteps;
use Vittas\Laravel\Internal\Web\OctaneSteps;
use Vittas\Laravel\Internal\Web\RequestSteps;
use Vittas\Laravel\Internal\Work\Commands;
use Vittas\Laravel\Internal\Work\Jobs;
use Vittas\Laravel\Internal\Work\QueueJobs;
use Vittas\Laravel\Internal\Work\QueueSteps;
use Vittas\Laravel\Internal\Work\ScheduleJobs;

/** Laravel finds and starts this by itself, so an app needs no code for it. */
final class VittasServiceProvider extends ServiceProvider
{
    private const CONFIG = __DIR__.'/../config/vittas.php';

    /** Watches from here on, because what other packages do while they start takes time as well. */
    public function register(): void
    {
        Safely::run(function (): void {
            $this->mergeConfigFrom(self::CONFIG, 'vittas');
            $sdk = Sdk::start($this->app);
            if ($sdk !== null) {
                $this->watch($sdk);
            }
        });
    }

    public function boot(): void
    {
        $this->publishes([self::CONFIG => $this->app->configPath('vittas.php')], 'vittas-config');
    }

    private function watch(Sdk $sdk): void
    {
        $jobs = new Jobs($sdk);
        Reports::watch($this->app, $sdk);
        QuerySteps::watch($this->app);
        RedisSteps::watch($this->app);
        HttpSteps::watch($this->app);
        MailSteps::watch($this->app);
        QueueSteps::watch($this->app);
        QueueJobs::watch($this->app, $sdk, $jobs);
        ServiceSteps::watch($this->app);
        if ($sdk->settings->sends(Signal::Logs)) {
            LogLines::watch($this->app, $sdk);
        }
        RequestSteps::watch($this->app, $sdk);
        LivewireSteps::watch($this->app);
        GraphQlSteps::watch($this->app);
        if (OctaneSteps::isRunning()) {
            OctaneSteps::watch($this->app, $sdk);
        } elseif (! $sdk->livesLong()) {
            RequestSteps::beginOnly($this->app, $sdk);
        } else {
            $commands = new Commands($this->app, $jobs);
            $commands->watch();
            ScheduleJobs::watch($this->app, $jobs, $commands);
            register_shutdown_function(Safely::listener(static function () use ($commands, $sdk): void {
                Memory::makeRoom();
                $commands->finish();
                $sdk->flush();
            }));
        }
    }
}
