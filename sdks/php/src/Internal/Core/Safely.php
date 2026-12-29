<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Core;

use Closure;
use Throwable;
use Vittas\Laravel\Internal\Send\Shared;

/** A mistake in the SDK costs a measurement, and never the answer of the app. */
final class Safely
{
    private const PREFIX = '[vittas] ';

    private const FILE = 'warnings';

    /** In seconds. */
    private const HOUR = 3_600;

    /** @var array<string, int> the warnings that need no repeating, with the time until then */
    private static array $said = [];

    /** Where other processes find out what was said, because PHP forgets it after each request. */
    private static ?Shared $shared = null;

    public static function rememberIn(Shared $shared): void
    {
        self::$shared = $shared;
        self::$said = [];
    }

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

    /** For what would come again with every request. Once in an hour is enough to find it in the log. */
    public static function warnOnce(string $message): void
    {
        $key = hash('xxh64', $message);
        $now = time();
        if ((self::$said[$key] ?? 0) > $now) {
            return;
        }
        $said = self::$said + (self::$shared?->read(self::FILE) ?? []);
        self::$said = array_filter($said, static fn (mixed $until) => is_int($until) && $until > $now);
        if (! isset(self::$said[$key])) {
            self::$said[$key] = $now + self::HOUR;
            self::$shared?->write(self::FILE, self::$said);
            self::warn($message);
        }
    }

    private static function warnAbout(Throwable $mistake): void
    {
        self::warnOnce('Could not measure a part of your app, which keeps working as usual: '
            .$mistake::class.': '.$mistake->getMessage()
            .' in '.$mistake->getFile().':'.$mistake->getLine());
    }
}
