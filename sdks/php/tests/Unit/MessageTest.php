<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Tests\Unit;

use PDOException;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use RuntimeException;
use TypeError;
use Vitthas\Laravel\Internal\Clean\Address;
use Vitthas\Laravel\Internal\Clean\Message;
use Vitthas\Laravel\Internal\Clean\Secrets;
use Vitthas\Laravel\Internal\Core\Code;

final class MessageTest extends TestCase
{
    /** @return iterable<string, array{string, string}> */
    public static function databaseErrors(): iterable
    {
        yield 'a value that is taken in MySQL' => [
            "SQLSTATE[23000]: Integrity constraint violation: 1062 Duplicate entry 'me@example.com' for key 'users.email'",
            "SQLSTATE[23000]: Integrity constraint violation: 1062 Duplicate entry '?' for key 'users.email'",
        ];
        yield 'a value that is taken in PostgreSQL' => [
            "SQLSTATE[23505]: Unique violation: 7 ERROR:  duplicate key value violates unique constraint \"users_email\"\nDETAIL:  Key (email)=(me@example.com) already exists.",
            'SQLSTATE[23505]: Unique violation: 7 ERROR:  duplicate key value violates unique constraint "users_email"',
        ];
        yield 'a value of the wrong type' => [
            "SQLSTATE[22P02]: Invalid text representation: 7 ERROR:  invalid input syntax for type bigint: \"secret\"\nCONTEXT:  unnamed portal parameter \$1 = '...'",
            'SQLSTATE[22P02]: Invalid text representation: 7 ERROR:  invalid input syntax for type bigint: "?"',
        ];
        yield 'a value that does not fit in MySQL' => [
            "SQLSTATE[22007]: Invalid datetime format: 1292 Incorrect datetime value: 'secret' for column 'paid_at' at row 1",
            "SQLSTATE[22007]: Invalid datetime format: 1292 Incorrect datetime value: '?' for column 'paid_at' at row 1",
        ];
        yield 'a server that does not answer' => [
            'SQLSTATE[HY000] [2002] Connection refused',
            'SQLSTATE[HY000] [2002] Connection refused: db:3306',
        ];
        yield 'a server that is named already' => [
            'SQLSTATE[HY000] [2002] php_network_getaddresses: getaddrinfo for db failed: Name or service not known',
            'SQLSTATE[HY000] [2002] php_network_getaddresses: getaddrinfo for db failed: Name or service not known',
        ];
    }

    #[DataProvider('databaseErrors')]
    public function test_an_error_of_a_database_has_no_values_of_the_row(string $message, string $expected): void
    {
        self::assertSame($expected, Message::of(new PDOException($message), 'db:3306'));
    }

    public function test_addresses_in_a_message_have_no_query_and_no_ids(): void
    {
        self::assertSame(
            'No answer from https://api.example.com/users/:id.',
            Message::of(new RuntimeException('No answer from https://api.example.com/users/12345?key=abc.'), null),
        );
    }

    public function test_a_wrong_argument_is_the_same_error_wherever_the_app_is_and_whoever_called(): void
    {
        Code::startsAt('/srv/releases/7');
        self::assertSame(
            'App\Stock::take(): Argument #1 ($amount) must be of type int, null given',
            Message::of(new TypeError('App\Stock::take(): Argument #1 ($amount) must be of type int, null given, called in /srv/releases/7/app/Cart.php on line 12'), null),
        );
        self::assertSame(
            'file_get_contents(storage/rates.json): Failed to open stream',
            Message::of(new RuntimeException('file_get_contents(/srv/releases/7/storage/rates.json): Failed to open stream'), null),
        );
        Code::startsAt('/');
    }

    /** @return iterable<string, array{string, string}> */
    public static function secrets(): iterable
    {
        yield 'a password' => ['password=hunter2 for ann', 'password=[Redacted] for ann'];
        yield 'json' => ['{"apiKey":"abc","id":5}', '{"apiKey":[Redacted],"id":5}'];
        yield 'an array of PHP' => ["'token' => 'abc'", "'token' => [Redacted]"];
        yield 'a header' => ['Authorization: Bearer abc.def', 'Authorization: [Redacted]'];
        yield 'an address' => ['pgsql://shop:abc@db:5432/shop', 'pgsql://shop:[Redacted]@db:5432/shop'];
        yield 'a count' => ['tokens: 512', 'tokens: 512'];
        yield 'nothing secret' => ['The order is late', 'The order is late'];
    }

    #[DataProvider('secrets')]
    public function test_what_is_named_like_a_secret_is_hidden(string $text, string $expected): void
    {
        self::assertSame($expected, Secrets::hide($text));
    }

    public function test_an_address_keeps_only_the_shape_of_its_path(): void
    {
        self::assertSame('api.example.com:8443/v1/bots/:id/send', Address::of('https://me:pw@api.example.com:8443/v1/bots/abc12345678/send?x=1#y')?->target);
        self::assertSame('https://example.com', Address::of('https://example.com')?->url);
        self::assertNull(Address::of('not an address'));
    }
}
