<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Tests\Unit;

use Illuminate\Filesystem\Filesystem;
use PHPUnit\Framework\TestCase;
use Vitthas\Laravel\Internal\Send\DeployedVersion;

final class DeployedVersionTest extends TestCase
{
    private const COMMIT = '0123456789abcdef0123456789abcdef01234567';

    private string $folder;

    protected function setUp(): void
    {
        $this->folder = sys_get_temp_dir().'/vitthas-version-'.bin2hex(random_bytes(6));
        mkdir("{$this->folder}/app", recursive: true);
        file_put_contents("{$this->folder}/app/Order.php", '<?php // one');
    }

    protected function tearDown(): void
    {
        (new Filesystem)->deleteDirectory($this->folder);
    }

    public function test_the_commit_that_the_host_tells_comes_first(): void
    {
        self::assertSame('0123456', DeployedVersion::find($this->folder, self::COMMIT, 'production'));
        self::assertSame('0123456', DeployedVersion::find($this->folder, self::COMMIT, 'local'));
    }

    public function test_the_commit_that_is_checked_out_is_found_wherever_git_keeps_it(): void
    {
        mkdir("{$this->folder}/.git/refs/heads", recursive: true);
        file_put_contents("{$this->folder}/.git/HEAD", "ref: refs/heads/main\n");
        file_put_contents("{$this->folder}/.git/packed-refs", "# pack-refs\n".self::COMMIT." refs/heads/main\n");
        self::assertSame('0123456', $this->find());

        file_put_contents("{$this->folder}/.git/refs/heads/main", str_repeat('ab', 20)."\n");
        self::assertSame('abababa', $this->find());

        file_put_contents("{$this->folder}/.git/HEAD", str_repeat('cd', 20)."\n");
        self::assertSame('cdcdcdc', $this->find());
    }

    public function test_the_file_that_deployer_leaves_is_read(): void
    {
        file_put_contents("{$this->folder}/REVISION", self::COMMIT."\n");

        self::assertSame('0123456', $this->find());
    }

    public function test_without_a_commit_the_code_makes_the_version(): void
    {
        $first = $this->find();
        self::assertMatchesRegularExpression('/^build [\da-f]{7}$/', $first);
        touch("{$this->folder}/app/Order.php", time() + 60);
        self::assertSame($first, $this->find());

        file_put_contents("{$this->folder}/app/Order.php", '<?php // two');
        self::assertNotSame($first, $this->find());
    }

    public function test_the_machine_of_a_developer_has_no_version(): void
    {
        self::assertSame('', DeployedVersion::find($this->folder, 'HEAD', 'local'));
    }

    private function find(): string
    {
        return DeployedVersion::find($this->folder, 'HEAD', 'production');
    }
}
