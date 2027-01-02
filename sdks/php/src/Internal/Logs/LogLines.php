<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Logs;

use Illuminate\Contracts\Foundation\Application;
use Illuminate\Database\QueryException;
use Illuminate\Log\Events\MessageLogged;
use Illuminate\Log\Logger;
use Throwable;
use Vittas\Laravel\Internal\Clean\Message;
use Vittas\Laravel\Internal\Clean\Secrets;
use Vittas\Laravel\Internal\Core\Clock;
use Vittas\Laravel\Internal\Core\Code;
use Vittas\Laravel\Internal\Core\Entry;
use Vittas\Laravel\Internal\Core\Failure;
use Vittas\Laravel\Internal\Core\Otlp;
use Vittas\Laravel\Internal\Core\Safely;
use Vittas\Laravel\Internal\Send\Sdk;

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

    /** For everything together that was logged next to one message. The rest of a large object is a payload. */
    private const MAX_VALUES_LENGTH = 16_384;

    /** What a value counts besides its name and text. */
    private const VALUE_LENGTH = 8;

    /** Where in the stack the code that writes to the log is at most. */
    private const DEPTH = 20;

    /** What is between that code and this one. */
    private const BETWEEN = ['Illuminate\\', 'Vittas\\', 'Psr\\'];

    public static function watch(Application $app, Sdk $sdk): void
    {
        $app->make('events')->listen(MessageLogged::class, Safely::listener(
            static fn (MessageLogged $event) => self::add($event, $sdk),
        ));
    }

    private static function add(MessageLogged $event, Sdk $sdk): void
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
        $severity = self::SEVERITIES[$event->level] ?? self::SEVERITIES['info'];
        // A line about an error has the text of the error in it, and many only have that: `Log::error($e->getMessage())`
        $isAboutError = $thrown instanceof Throwable || $severity >= self::SEVERITIES['error'];
        $attributes += self::cleanAll($context, $isAboutError);
        $line = [
            'timeUnixNano' => (string) Clock::now(),
            'severityNumber' => $severity,
            'severityText' => $event->level,
            'body' => ['stringValue' => self::messageOf($event, $thrown, $isAboutError)],
            'attributes' => Otlp::attributes($attributes),
        ];
        $step = Entry::current()?->now();
        if ($step !== null) {
            $step->keep();
            $line['traceId'] = $step->entry->traceId;
            $line['spanId'] = $step->id();
        }
        $sdk->outbox()->addLine($writer, Otlp::json($line));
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
                return [$logger, Code::readable($frame['class'])];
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

    private static function messageOf(MessageLogged $event, mixed $thrown, bool $isAboutError): string
    {
        $message = (string) $event->message;
        if ($thrown instanceof Throwable && $thrown->getMessage() !== '') {
            // Laravel puts the query with its values around what the database said
            $cause = $thrown instanceof QueryException ? $thrown->getPrevious() ?? $thrown : $thrown;
            $message = str_replace($thrown->getMessage(), Message::of($cause, null), $message);
        }

        return $isAboutError ? Message::ofError($message) : Message::clean($message);
    }

    /**
     * @param  array<mixed>  $context
     * @return array<string, string|int|float|bool>
     */
    private static function cleanAll(array $context, bool $isAboutError): array
    {
        $cleaned = [];
        $left = self::MAX_VALUES_LENGTH;
        foreach ($context as $name => $value) {
            $left -= strlen((string) $name) + self::VALUE_LENGTH;
            if ($left <= 0) {
                break;
            }
            $value = self::clean((string) $name, $value, $isAboutError);
            if (is_string($value)) {
                $value = substr($value, 0, $left);
                $left -= strlen($value);
            }
            $cleaned[(string) $name] = $value;
        }

        return $cleaned;
    }

    /** Numbers and booleans are never secrets. */
    private static function clean(string $name, mixed $value, bool $isAboutError): string|int|float|bool
    {
        if (is_int($value) || is_float($value) || is_bool($value)) {
            return $value;
        }
        if (Secrets::isSecret($name)) {
            return Secrets::HIDDEN;
        }

        if ($value instanceof Throwable) {
            return Code::readable($value::class).': '.Message::of($value, null);
        }

        if (is_array($value)) {
            $left = 2 * Secrets::MAX_LENGTH;
            $value = self::firstPart($value, $left);
        }
        $text = Otlp::text($value);

        return $isAboutError ? Message::ofError($text) : Secrets::hide(Message::withoutQuery($text));
    }

    /**
     * As much of an array as cleaning reads. A whole one can be a report of 100 MB, and the app has to wait until it is
     * text, which takes memory that PHP may not have.
     *
     * @param  array<mixed>  $values
     * @return array<mixed>
     */
    private static function firstPart(array $values, int &$left): array
    {
        $part = [];
        foreach ($values as $name => $value) {
            if ($left <= 0) {
                break;
            }
            $left--;
            if (is_string($value)) {
                $value = substr($value, 0, $left);
                $left -= strlen($value);
            }
            $part[$name] = is_array($value) ? self::firstPart($value, $left) : $value;
        }

        return $part;
    }
}
