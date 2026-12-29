<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Core;

use Illuminate\Validation\ValidationException;
use Throwable;
use Vittas\Laravel\Internal\Clean\Message;
use WeakMap;

/** What an exception is about, without the exception itself. */
final class Failure
{
    /**
     * The same exception passes through several steps but is a single event. Does not keep it alive,
     * because PHP frees what an exception holds, such as a lock, as soon as the app is done with it.
     *
     * @var WeakMap<Throwable, self>|null
     */
    private static ?WeakMap $known = null;

    /** A step ended with it, so the ones around that step only passed it on. */
    public bool $hasStep = false;

    /** The app itself said that this is an error, whatever the caller got. */
    public bool $isDeclared = false;

    private bool $isRecorded = false;

    /** @param  string|null  $invalid  the fields that were not accepted, when it is about the input */
    private function __construct(
        private readonly string $type,
        private readonly string $message,
        private readonly string $stack,
        private readonly string $sqlState,
        private readonly ?string $invalid,
        /** The app caught it, and nobody else has seen it. */
        private readonly bool $isUnknown = false,
    ) {}

    /** @param  string  $type  the general one, because no more is known */
    public static function caught(string $type): self
    {
        return new self($type, '', '', '', null, isUnknown: true);
    }

    /**
     * What an exception is about. The same one always gives the same object, also inside another one.
     *
     * @param  string|null  $server  that the step wanted to reach, which few messages name
     */
    public static function of(Throwable $thrown, ?string $server = null): self
    {
        self::$known ??= new WeakMap;
        $chain = Causes::of($thrown);
        $failure = self::find($chain) ?? self::read($chain, $server);
        foreach ($chain as $cause) {
            self::$known[$cause] = $failure;
        }

        return $failure;
    }

    /** Whether it was seen before, such as in a job that has ended. */
    public static function isKnown(Throwable $thrown): bool
    {
        return self::find(Causes::of($thrown)) !== null;
    }

    /** @param  non-empty-list<Throwable>  $chain */
    private static function find(array $chain): ?self
    {
        foreach ($chain as $cause) {
            if (isset(self::$known[$cause])) {
                return self::$known[$cause];
            }
        }

        return null;
    }

    /**
     * Describes the root cause, because the exceptions around it only say which libraries it passed.
     *
     * @param  non-empty-list<Throwable>  $chain
     */
    private static function read(array $chain, ?string $server): self
    {
        $root = $chain[count($chain) - 1];
        $sqlState = Causes::sqlStateOf($root);
        $type = $sqlState === '' ? Code::readable($root::class) : $sqlState;
        $message = Message::of($root, $server);
        $invalid = null;
        foreach ($chain as $cause) {
            if ($cause instanceof ValidationException) {
                $invalid = InvalidFields::in($cause);
            }
        }

        return new self($type, $message, Stack::of($root, $type, $message), $sqlState, $invalid);
    }

    /** @return array<string, string> */
    public function describe(): array
    {
        return [
            Names::EXCEPTION_TYPE => $this->type,
            Names::EXCEPTION_MESSAGE => $this->message,
            Names::EXCEPTION_STACK => $this->stack,
        ];
    }

    public function record(Step $step, Outcome $outcome): void
    {
        if ($step->attribute(Names::ERROR_TYPE) === null) {
            $step->describe([Names::ERROR_TYPE => $this->type, Names::INVALID => $this->invalid]);
        }
        if (! $this->isFailure($step->layer, $outcome)) {
            return;
        }
        $step->markFailed($this->message);
        if (! $this->isRecorded && ! $this->isUnknown) {
            $this->isRecorded = true;
            $step->addException($this->describe());
        }
    }

    /**
     * Laravel throws exceptions for things that are expected too, such as an order that does not exist.
     * Whether it was expected shows in what the app made of it.
     */
    private function isFailure(Layer $layer, Outcome $outcome): bool
    {
        return $this->isDeclared || match ($layer) {
            Layer::External => true,
            // Databases number their errors by the SQL standard, and 23 is for data that breaks a rule,
            // such as an email address that is already taken. One that nobody has seen can be that too.
            Layer::Db => $outcome !== Outcome::Rejected || ! ($this->isUnknown || str_starts_with($this->sqlState, '23')),
            Layer::Provider => $outcome === Outcome::Failed || $outcome === Outcome::Unknown,
            default => $outcome !== Outcome::Rejected && $outcome !== Outcome::Abandoned,
        };
    }
}
