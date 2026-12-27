<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Work;

use Illuminate\Console\Events\CommandFinished;
use Illuminate\Console\Events\CommandStarting;
use Illuminate\Contracts\Console\Kernel;
use Illuminate\Contracts\Foundation\Application;
use Illuminate\Foundation\Console\ClosureCommand;
use ReflectionProperty;
use Symfony\Component\Console\Command\Command;
use Vitthas\Laravel\Internal\Core\Code;
use Vitthas\Laravel\Internal\Core\Safely;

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

    public function __construct(
        private readonly Application $app,
        private readonly Jobs $jobs,
    ) {}

    public function watch(): void
    {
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
                $this->jobs->end(array_pop($this->running));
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

    private function find(?string $name): ?Command
    {
        return $name === null ? null : $this->app->make(Kernel::class)->all()[$name] ?? null;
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
