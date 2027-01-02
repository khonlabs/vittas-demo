<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests\Unit;

use Illuminate\Filesystem\Filesystem;
use PHPUnit\Framework\Attributes\TestWith;
use PHPUnit\Framework\TestCase;
use Vittas\Laravel\Internal\Metrics\Processors;

final class ProcessorsTest extends TestCase
{
    private string $folder;

    protected function setUp(): void
    {
        $this->folder = sys_get_temp_dir().'/vittas-processors-'.bin2hex(random_bytes(6));
        mkdir("{$this->folder}/self", recursive: true);
        mkdir("{$this->folder}/shop");
    }

    protected function tearDown(): void
    {
        (new Filesystem)->deleteDirectory($this->folder);
    }

    #[TestWith(['f', 'max 100000', 4])]
    #[TestWith(['3', 'max 100000', 2])]
    #[TestWith(['ff,ffffffff', 'max 100000', 40])]
    #[TestWith(['f', '250000 100000', 2])]
    #[TestWith(['f', '50000 100000', 1])]
    #[TestWith(['3', '800000 100000', 2])]
    public function test_only_the_processors_that_php_may_use_count(string $allowed, string $limit, int $expected): void
    {
        file_put_contents("{$this->folder}/self/status", "Name:\tphp\nCpus_allowed:\t{$allowed}\nCpus_allowed_list:\t0-3\n");
        file_put_contents("{$this->folder}/self/cgroup", "0::/shop\n");
        file_put_contents("{$this->folder}/shop/cpu.max", "{$limit}\n");

        self::assertSame($expected, Processors::available($this->folder, $this->folder));
    }

    public function test_nothing_is_known_without_linux(): void
    {
        self::assertNull(Processors::available($this->folder, $this->folder));
    }
}
