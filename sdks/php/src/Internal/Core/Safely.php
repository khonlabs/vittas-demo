<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Core;

use Closure;
use Throwable;

/** A mistake in the SDK costs a measurement, and never the answer of the app. */
final class Safely
{
    private const PREFIX = '[vitthas] ';

    /** The same mistake can come with every request. */
    private static bool $hasWarned = false;

    /**
     * @template T
     *
     * @param  Closure(): T  $work
     * @return T|null
     */
    public static function run(Closure $work): mixed
    {
        try {
            return $work();
        } catch (Throwable $mistake) {
            self::warnAbout($mistake);

            return null;
        }
    }

    /** The same for work that something else calls later, such as a listener. */
    public static function listener(Closure $work): Closure
    {
        // Gives nothing back, because a listener that answers can stop the ones after it
        return static function (mixed ...$arguments) use ($work): void {
            try {
                $work(...$arguments);
            } catch (Throwable $mistake) {
                self::warnAbout($mistake);
            }
        };
    }

    /** Goes to the log of PHP and not to the one of the app, which the SDK measures itself. */
    public static function warn(string $message): void
    {
        error_log(self::PREFIX.$message);
    }

    private static function warnAbout(Throwable $mistake): void
    {
        if (self::$hasWarned) {
            return;
        }
        self::$hasWarned = true;
        self::warn('Could not measure a part of your app, which keeps working as usual: '
            .$mistake::class.': '.$mistake->getMessage()
            .' in '.$mistake->getFile().':'.$mistake->getLine());
    }
}
