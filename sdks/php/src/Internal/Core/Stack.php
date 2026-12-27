<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Core;

use Throwable;

/**
 * The stack of an exception the way PHP prints it, with three differences: paths start at the folder of
 * the app, there are no arguments, because those are data of the user, and what says nothing is left out.
 */
final class Stack
{
    /** The SDK, and what Laravel puts between any two middleware and around a warning of PHP. */
    private const NOISE = [
        'Vitthas\\Laravel\\',
        'Illuminate\\Pipeline\\Pipeline',
        'Illuminate\\Foundation\\Bootstrap\\HandleExceptions',
    ];

    /** Enough to get from any library to the code of the app. */
    private const MAX_FRAMES = 100;

    /** Blade writes the path of a view at the end of the PHP that it makes from it. */
    private const VIEW = '~/\*\*PATH (.+?) ENDPATH\*\*/~';

    public static function of(Throwable $thrown, string $type, string $message): string
    {
        $place = self::place($thrown->getFile(), $thrown->getLine());
        $lines = ["{$type}: {$message} in {$place}", 'Stack trace:'];
        foreach (self::calls($thrown) as $number => [$function, $caller]) {
            $lines[] = "#{$number} {$caller}: {$function}()";
        }
        $lines[] = '#'.(count($lines) - 2).' {main}';

        return implode("\n", $lines);
    }

    /**
     * Each function with the place that called it.
     *
     * @return list<array{string, string}>
     */
    private static function calls(Throwable $thrown): array
    {
        $calls = [];
        $last = null;
        foreach ($thrown->getTrace() as $frame) {
            $file = $frame['file'] ?? null;
            $caller = $file === null ? '[internal function]' : self::called($file, $frame['line'] ?? 0);
            if (self::isNoise($frame['class'] ?? '')) {
                // Whoever called what is left out called the function before it
                $last = $last === null ? null : [$last[0], $caller];

                continue;
            }
            if ($last !== null) {
                $calls[] = $last;
            }
            $last = [Code::readable(($frame['class'] ?? '').($frame['type'] ?? '').$frame['function']), $caller];
            if (count($calls) === self::MAX_FRAMES) {
                return $calls;
            }
        }

        return $last === null ? $calls : [...$calls, $last];
    }

    private static function isNoise(string $class): bool
    {
        foreach (self::NOISE as $prefix) {
            if (str_starts_with($class, $prefix)) {
                return true;
            }
        }

        return false;
    }

    private static function place(string $file, int $line): string
    {
        return Code::relative(self::source($file)).':'.$line;
    }

    private static function called(string $file, int $line): string
    {
        return Code::relative(self::source($file))."({$line})";
    }

    /** The view that people wrote, instead of what Blade made of it. */
    private static function source(string $file): string
    {
        if (! str_contains($file, '/framework/views/')) {
            return $file;
        }
        $size = (int) @filesize($file);
        $end = (string) @file_get_contents($file, offset: max(0, $size - 1024));

        return preg_match(self::VIEW, $end, $found) === 1 ? $found[1] : $file;
    }
}
