<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Logs;

use Illuminate\Contracts\Foundation\Application;
use Illuminate\Database\QueryException;
use Illuminate\Log\Events\MessageLogged;
use Illuminate\Log\Logger;
use Stringable;
use Throwable;
use Vitthas\Laravel\Internal\Clean\Message;
use Vitthas\Laravel\Internal\Clean\Secrets;
use Vitthas\Laravel\Internal\Core\Clock;
use Vitthas\Laravel\Internal\Core\Entry;
use Vitthas\Laravel\Internal\Core\Failure;
use Vitthas\Laravel\Internal\Core\Otlp;
use Vitthas\Laravel\Internal\Core\Safely;
use Vitthas\Laravel\Internal\Send\Outbox;

/** What the app writes to its log, without the secrets in it. */
final class LogLines
{
    /** How OpenTelemetry numbers the levels of a log. */
    private const SEVERITIES = [
        'debug' => 5,
        'info' => 9,
        'notice' => 10,
        'warning' => 13,
        'error' => 17,
        'critical' => 18,
        'alert' => 19,
        'emergency' => 21,
    ];

    /** Longer than this is a payload that someone printed whole. */
    private const MAX_LENGTH = 8_192;

    /** Where in the stack the code that writes to the log is at most. */
    private const DEPTH = 20;

    /** What is between that code and this one. */
    private const BETWEEN = ['Illuminate\\', 'Vitthas\\', 'Psr\\'];

    public static function watch(Application $app, Outbox $outbox): void
    {
        $app->make('events')->listen(MessageLogged::class, Safely::listener(
            static fn (MessageLogged $event) => self::add($event, $outbox),
        ));
    }

    private static function add(MessageLogged $event, Outbox $outbox): void
    {
        [$logger, $writer] = self::findWriter();
        // Older versions of Laravel also tell about lines that the settings of the log leave out
        if ($logger !== null && ! self::isWritten($logger, $event->level)) {
            return;
        }
        $context = $event->context;
        $thrown = $context['exception'] ?? null;
        $attributes = [];
        if ($thrown instanceof Throwable) {
            unset($context['exception']);
            $attributes = Failure::of($thrown)->describe();
        }
        foreach ($context as $name => $value) {
            $attributes[(string) $name] = self::clean((string) $name, $value);
        }
        $line = [
            'timeUnixNano' => (string) Clock::now(),
            'severityNumber' => self::SEVERITIES[$event->level] ?? 9,
            'severityText' => $event->level,
            'body' => ['stringValue' => self::messageOf($event, $thrown)],
            'attributes' => Otlp::attributes($attributes),
        ];
        $step = Entry::current()?->now();
        if ($step !== null) {
            $step->keep();
            $line['traceId'] = $step->entry->traceId;
            $line['spanId'] = $step->id();
        }
        $outbox->addLine($writer, $line);
    }

    /**
     * The event does not say who wrote the line, so this looks at the functions that led to it.
     *
     * @return array{Logger|null, string}
     */
    private static function findWriter(): array
    {
        $logger = null;
        foreach (debug_backtrace(DEBUG_BACKTRACE_PROVIDE_OBJECT | DEBUG_BACKTRACE_IGNORE_ARGS, self::DEPTH) as $frame) {
            $object = $frame['object'] ?? null;
            $logger ??= $object instanceof Logger ? $object : null;
            if ($logger !== null && isset($frame['class']) && ! self::isBetween($frame['class'])) {
                return [$logger, $frame['class']];
            }
        }

        return [$logger, ''];
    }

    private static function isBetween(string $class): bool
    {
        foreach (self::BETWEEN as $prefix) {
            if (str_starts_with($class, $prefix)) {
                return true;
            }
        }

        return false;
    }

    private static function isWritten(Logger $logger, string $level): bool
    {
        $monolog = $logger->getLogger();

        return ! method_exists($monolog, 'isHandling') || $monolog->isHandling($level);
    }

    private static function messageOf(MessageLogged $event, mixed $thrown): string
    {
        $message = (string) $event->message;
        if ($thrown instanceof Throwable && $thrown->getMessage() !== '') {
            // Laravel puts the query with its values around what the database said
            $cause = $thrown instanceof QueryException ? $thrown->getPrevious() ?? $thrown : $thrown;
            $message = str_replace($thrown->getMessage(), Message::of($cause, null), $message);
        }

        // Looking for secrets in all of a very long text costs time. Twice the length, so none is cut in half.
        return substr(Message::clean(substr($message, 0, 2 * self::MAX_LENGTH)), 0, self::MAX_LENGTH);
    }

    /** Numbers and booleans are never secrets. */
    private static function clean(string $name, mixed $value): string|int|float|bool
    {
        if (is_int($value) || is_float($value) || is_bool($value)) {
            return $value;
        }
        if (Secrets::isSecret($name)) {
            return Secrets::HIDDEN;
        }
        $text = match (true) {
            is_string($value) || $value instanceof Stringable => (string) $value,
            $value === null => 'null',
            default => (string) json_encode($value, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PARTIAL_OUTPUT_ON_ERROR),
        };

        return substr(Secrets::hide(substr($text, 0, 2 * self::MAX_LENGTH)), 0, self::MAX_LENGTH);
    }
}
