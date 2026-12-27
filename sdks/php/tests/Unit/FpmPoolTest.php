<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Tests\Unit;

use PHPUnit\Framework\Attributes\TestWith;
use PHPUnit\Framework\TestCase;
use Vitthas\Laravel\Internal\Metrics\FpmPool;

final class FpmPoolTest extends TestCase
{
    #[TestWith([80237, false])]
    #[TestWith([80338, false])]
    #[TestWith([80427, false])]
    #[TestWith([80428, true])]
    #[TestWith([80500, false])]
    #[TestWith([80512, false])]
    #[TestWith([80513, true])]
    #[TestWith([80600, true])]
    public function test_only_versions_without_a_known_crash_are_asked_for_the_pool(int $version, bool $isSafe): void
    {
        self::assertSame($isSafe, FpmPool::isSafeToAsk($version));
    }
}
