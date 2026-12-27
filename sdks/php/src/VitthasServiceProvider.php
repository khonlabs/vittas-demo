<?php

declare(strict_types=1);

namespace Vitthas\Laravel;

use Illuminate\Support\ServiceProvider;
use Vitthas\Laravel\Internal\Core\Reports;
use Vitthas\Laravel\Internal\Core\Safely;
use Vitthas\Laravel\Internal\Database\QuerySteps;
use Vitthas\Laravel\Internal\Database\RedisSteps;
use Vitthas\Laravel\Internal\Logs\LogLines;
use Vitthas\Laravel\Internal\Outgoing\HttpSteps;
use Vitthas\Laravel\Internal\Outgoing\MailSteps;
use Vitthas\Laravel\Internal\Send\Sdk;
use Vitthas\Laravel\Internal\Send\Signal;
use Vitthas\Laravel\Internal\Service\ServiceSteps;
use Vitthas\Laravel\Internal\Web\GraphQlSteps;
use Vitthas\Laravel\Internal\Web\LivewireSteps;
use Vitthas\Laravel\Internal\Web\OctaneSteps;
use Vitthas\Laravel\Internal\Web\RequestSteps;
use Vitthas\Laravel\Internal\Work\Commands;
use Vitthas\Laravel\Internal\Work\Jobs;
use Vitthas\Laravel\Internal\Work\QueueJobs;
use Vitthas\Laravel\Internal\Work\QueueSteps;
use Vitthas\Laravel\Internal\Work\ScheduleJobs;

/** Laravel finds and starts this by itself, so an app needs no code for it. */
final class VitthasServiceProvider extends ServiceProvider
{
    private const CONFIG = __DIR__.'/../config/vitthas.php';

    /** Watches from here on, because what other packages do while they start takes time as well. */
    public function register(): void
    {
        $this->mergeConfigFrom(self::CONFIG, 'vitthas');
        Safely::run(function (): void {
            $sdk = Sdk::start($this->app);
            if ($sdk !== null) {
                $this->watch($sdk);
            }
        });
    }

    public function boot(): void
    {
        $this->publishes([self::CONFIG => $this->app->configPath('vitthas.php')], 'vitthas-config');
    }

    private function watch(Sdk $sdk): void
    {
        $jobs = new Jobs($sdk);
        Reports::watch($this->app, $sdk->outbox);
        QuerySteps::watch($this->app);
        RedisSteps::watch($this->app);
        HttpSteps::watch($this->app);
        MailSteps::watch($this->app);
        QueueSteps::watch($this->app);
        QueueJobs::watch($this->app, $sdk, $jobs);
        ServiceSteps::watch($this->app);
        if ($sdk->settings->sends(Signal::Logs)) {
            LogLines::watch($this->app, $sdk->outbox);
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
                $commands->finish();
                $sdk->flush();
            }));
        }
    }
}
