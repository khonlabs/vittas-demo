<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Core;

use PDOException;
use Throwable;

/** Looks through an exception and everything that caused it. */
final class Causes
{
    /** A cause that leads back to itself must not hang. */
    private const ENOUGH = 32;

    /**
     * From the exception that the app sees to the root cause.
     *
     * @return non-empty-list<Throwable>
     */
    public static function of(Throwable $thrown): array
    {
        $chain = [$thrown];
        while (($thrown = $thrown->getPrevious()) !== null && count($chain) < self::ENOUGH) {
            $chain[] = $thrown;
        }

        return $chain;
    }

    /**
     * @param  non-empty-list<Throwable>  $chain
     * @param  list<class-string>  $classes
     */
    public static function hasOne(array $chain, array $classes): bool
    {
        foreach ($chain as $cause) {
            foreach ($classes as $class) {
                if ($cause instanceof $class) {
                    return true;
                }
            }
        }

        return false;
    }

    /**
     * The code that databases give an error, such as `23505`. Empty for other exceptions,
     * and for `HY000`, which stands for any error that has no code.
     */
    public static function sqlStateOf(Throwable $root): string
    {
        if (! $root instanceof PDOException) {
            return '';
        }
        $state = $root->errorInfo[0] ?? $root->getCode();
        // An error while connecting only has its code in the message
        if (! is_string($state) && preg_match('/^SQLSTATE\[(\w{5})\]/', $root->getMessage(), $found) === 1) {
            $state = $found[1];
        }

        return is_string($state) && strlen($state) === 5 && $state !== 'HY000' ? $state : '';
    }
}
