<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Metrics;

/** How many processors PHP may use, which can be fewer than the machine has. Only Linux tells. */
final class Processors
{
    public static function available(string $processes = '/proc', string $groups = '/sys/fs/cgroup'): ?int
    {
        // Written as a number with one bit for each processor, in groups of 8 digits
        $status = (string) @file_get_contents("{$processes}/self/status");
        if (preg_match('/^Cpus_allowed:\s+([0-9a-f,]+)$/m', $status, $found) !== 1) {
            return null;
        }
        $allowed = 0;
        foreach (str_split(str_replace(',', '', $found[1])) as $digit) {
            $allowed += substr_count(decbin((int) hexdec($digit)), '1');
        }

        return max(1, min($allowed, self::limitOfContainer($processes, $groups) ?? $allowed));
    }

    /** In whole processors, because Node.js counts them like this too. */
    private static function limitOfContainer(string $processes, string $groups): ?int
    {
        $group = trim((string) @file_get_contents("{$processes}/self/cgroup"));
        if (! str_starts_with($group, '0::/')) {
            return null;
        }
        $limit = (string) @file_get_contents($groups.substr($group, 3).'/cpu.max');

        return preg_match('/^(\d+) (\d+)$/', trim($limit), $found) === 1 ? intdiv((int) $found[1], (int) $found[2]) : null;
    }
}
