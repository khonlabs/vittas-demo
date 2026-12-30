<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests\Unit;

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use Vittas\Laravel\Internal\Clean\Sql;

final class SqlTest extends TestCase
{
    /** @return iterable<string, array{string, string, 2?: bool}> */
    public static function queries(): iterable
    {
        yield 'text' => ["select * from users where name = 'O''Brien'", 'select * from users where name = ?'];
        yield 'numbers' => ['select 1, 2.5, 3e10, 0xff from t limit 10', 'select ?, ?, ?, ? from t limit ?'];
        yield 'names with digits' => ['select total2, "a1" from t1 where x = $1', 'select total2, "a1" from t1 where x = $1'];
        yield 'numbers with _' => ['select 4242_4242, 0xff_ff, a_1 from t2', 'select ?, ?, a_1 from t2'];
        yield 'comments' => ["select 1 -- user 5\n/* key=abc */ from t", 'select ? from t'];
        yield 'comments in a comment' => ['select a /* by /* the */ jane */ from t', 'select a from t'];
        yield 'dollar quotes' => ['select $tag$secret$tag$', 'select ?'];
        yield 'backslashes in PostgreSQL' => ["select E'it\\'s secret', 'a\\', 1", 'select ?, ?, ?'];
        yield 'text that was cut' => ["insert into t values ('secr", 'insert into t values (?'];
        yield 'text that was cut after a backslash' => ["insert into t values (E'secret\\", 'insert into t values (?'];
        yield 'text that was cut after a backslash in MySQL' => ["insert into t values ('secret\\", 'insert into t values (?', true];
        yield 'a line break behind a backslash in MySQL' => ["select 'a\\\n secret'", 'select ?', true];
        yield 'double quotes in MySQL' => ['select "secret" from `t`', 'select ? from `t`', true];
        yield 'backslashes in MySQL' => ["select 'it\\'s secret'", 'select ?', true];
        yield 'comments in MySQL' => ["select 1 # secret\n+ 2 /* a /* b */ from t", 'select ? + ? from t', true];
    }

    #[DataProvider('queries')]
    public function test_a_query_keeps_its_shape_and_loses_its_values(string $query, string $expected, bool $isMySql = false): void
    {
        self::assertSame($expected, Sql::clean($query, $isMySql));
    }

    public function test_a_very_long_query_is_cut_in_little_time(): void
    {
        $query = 'insert into t values '.str_repeat("('it''s secret', 12345), ", 100_000);
        $startedAt = hrtime(true);
        $clean = Sql::clean($query, false);

        self::assertLessThan(16_384, strlen($clean));
        self::assertStringNotContainsString('secret', $clean);
        self::assertLessThan(50, (hrtime(true) - $startedAt) / 1e6);
    }

    /** @return iterable<string, array{string, string}> */
    public static function names(): iterable
    {
        yield 'select' => ['select * from "orders" where id = ?', 'SELECT orders'];
        yield 'schema' => ['select * from "shop"."orders"', 'SELECT orders'];
        yield 'insert' => ['insert into `orders` (a) values (?)', 'INSERT orders'];
        yield 'update' => ['update orders set a = ?', 'UPDATE orders'];
        yield 'delete' => ['delete from orders', 'DELETE orders'];
        yield 'function with from' => ['select extract(hour from created_at) from orders', 'SELECT orders'];
        yield 'table' => ['create table if not exists orders (id int)', 'CREATE orders'];
        yield 'nothing to name' => ['select ?', 'SELECT'];
    }

    #[DataProvider('names')]
    public function test_a_query_is_known_by_what_it_does_to_which_table(string $query, string $expected): void
    {
        self::assertSame($expected, Sql::summary($query));
    }
}
