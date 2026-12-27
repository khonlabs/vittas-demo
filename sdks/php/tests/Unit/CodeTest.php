<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Tests\Unit;

use PHPUnit\Framework\TestCase;
use RuntimeException;
use Vitthas\Laravel\Internal\Core\Code;

final class CodeTest extends TestCase
{
    public function test_names_that_php_makes_have_no_paths_in_them(): void
    {
        $nameless = new class('') extends RuntimeException {};

        self::assertSame('RuntimeException@anonymous', Code::readable($nameless::class));
        self::assertSame('{closure}', Code::readable('{closure:/srv/app/routes/web.php:12}'));
        self::assertSame('App\Cart->{closure}', Code::readable('App\Cart->{closure:App\Cart::total():12}'));
    }

    public function test_a_path_starts_at_the_folder_of_the_app(): void
    {
        Code::startsAt('/srv/app');

        self::assertSame('routes/web.php', Code::relative('/srv/app/routes/web.php'));
        self::assertSame('/srv/apple/web.php', Code::relative('/srv/apple/web.php'));
    }

    public function test_a_class_is_known_by_its_name_and_its_module(): void
    {
        self::assertSame('OrderService', Code::nameOf('App\Services\OrderService'));
        self::assertSame('App\Services', Code::moduleOf('App\Services\OrderService'));
        self::assertSame('', Code::moduleOf('Order'));
    }
}
