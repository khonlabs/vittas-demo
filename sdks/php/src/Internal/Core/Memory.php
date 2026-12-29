<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Core;

final class Memory
{
    /** In bytes. Packing what a request can measure at most takes less. */
    private const NEEDED = 16 * 1024 * 1024;

    /**
     * Lets PHP take a little more than it may when the app has used up everything. The process is about to end,
     * and a second error would also stop what the app does at the end.
     */
    public static function makeRoom(): void
    {
        $limit = ini_parse_quantity((string) ini_get('memory_limit'));
        $needed = memory_get_usage(true) + self::NEEDED;
        if ($limit > 0 && $limit < $needed) {
            @ini_set('memory_limit', (string) $needed);
        }
    }
}
