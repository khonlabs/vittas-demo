<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Work;

use Illuminate\Console\Application as Artisan;
use Illuminate\Console\Events\CommandFinished;
use Illuminate\Console\Events\CommandStarting;
use Illuminate\Contracts\Foundation\Application;
use Illuminate\Foundation\Console\ClosureCommand;
use ReflectionProperty;
use Symfony\Component\Console\Command\Command;
use Vittas\Laravel\Internal\Core\Code;
use Vittas\Laravel\Internal\Core\Safely;

/**
 * The Artisan commands that the app has itself, whether a schedule or a person starts them.
 * Those of Laravel, such as `migrate` and `queue:work`, say nothing about the app.
 */
final class Commands
{
    public const NATIVE = 'artisan command';

    /** @var list<object> */
    private array $running = [];

    private bool $hasFailed = false;

    private ?Artisan $artisan = null;

    public function __construct(
        private readonly Application $app,
        private readonly Jobs $jobs,
    ) {}

    public function watch(): void
    {
        Artisan::starting(Safely::listener(function (Artisan $artisan): void {
            $this->artisan = $artisan;
        }));
        $events = $this->app->make('events');
        $events->listen(CommandStarting::class, Safely::listener(function (CommandStarting $event): void {
            $command = $this->find($event->command);
            // The same command can run inside of itself
            $this->running[] = $owner = (object) ['name' => $event->command];
            if ($command !== null && self::isOfApp($command)) {
                $class = $command instanceof ClosureCommand ? null : $command::class;
                $this->jobs->begin($owner, (string) $event->command, self::NATIVE, $class);
            }
        }));
        $events->listen(CommandFinished::class, Safely::listener(function (CommandFinished $event): void {
            if ($event->exitCode !== 0 && count($this->running) === 1) {
                // Laravel tells only after this what the exception was, and then the process ends
                $this->hasFailed = true;
            } elseif ($this->running !== []) {
                $this->jobs->end(array_pop($this->running), hasFailed: $event->exitCode !== 0);
            }
        }));
    }

    /** Ends the command that the process was started for. */
    public function finish(): void
    {
        $owner = $this->running[0] ?? null;
        if ($owner !== null) {
            $this->running = [];
            $this->jobs->end($owner, hasFailed: $this->hasFailed);
        }
    }

    /** Whether the command measures itself, in the process that it runs in. */
    public function measuresItself(string $name): bool
    {
        $command = $this->find($name);

        return $command !== null && self::isOfApp($command);
    }

    /** Asks for this one only. Making a list would create every command of the app, whatever their constructors do. */
    private function find(?string $name): ?Command
    {
        return $name !== null && $this->artisan?->has($name) === true ? $this->artisan->get($name) : null;
    }

    private static function isOfApp(Command $command): bool
    {
        if ($command instanceof ClosureCommand) {
            // Such as those in routes/console.php
            $function = (new ReflectionProperty(ClosureCommand::class, 'callback'))->getValue($command);

            return $function instanceof \Closure && Code::isFunctionOfApp($function);
        }

        return Code::isOfApp($command::class);
    }
}
