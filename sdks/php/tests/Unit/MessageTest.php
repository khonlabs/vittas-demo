<?php

declare(strict_types=1);

namespace Vittas\Laravel\Tests\Unit;

use Illuminate\Translation\ArrayLoader;
use Illuminate\Translation\Translator;
use Illuminate\Validation\Factory;
use Illuminate\Validation\ValidationException;
use PDOException;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use RuntimeException;
use TypeError;
use Vittas\Laravel\Internal\Clean\Address;
use Vittas\Laravel\Internal\Clean\Message;
use Vittas\Laravel\Internal\Clean\Secrets;
use Vittas\Laravel\Internal\Core\Code;

final class MessageTest extends TestCase
{
    /** @return array<string, array{string, string}> */
    private static function shared(string $part): array
    {
        $list = self::cases()[$part];

        return array_combine(array_column($list, 0), $list);
    }

    /** @return array{text: list<array{string, string}>, errors: list<array{string, string}>, paths: list<array{string, string}>, repeated: list<string>} */
    private static function cases(): array
    {
        return json_decode((string) file_get_contents(dirname(__DIR__, 3).'/cleaning.json'), true);
    }

    /** @return array<string, array{string, string}> */
    public static function texts(): array
    {
        return self::shared('text');
    }

    #[DataProvider('texts')]
    public function test_every_sdk_hides_the_same_secrets(string $text, string $expected): void
    {
        self::assertSame($expected, Secrets::hide($text));
    }

    /** @return array<string, array{string, string}> */
    public static function sharedErrors(): array
    {
        return self::shared('errors');
    }

    #[DataProvider('sharedErrors')]
    public function test_every_sdk_hides_the_same_values_of_rows_whatever_the_exception_is(string $message, string $expected): void
    {
        self::assertSame($expected, Message::of(new RuntimeException($message), null));
    }

    /** @return array<string, array{string, string}> */
    public static function paths(): array
    {
        return self::shared('paths');
    }

    #[DataProvider('paths')]
    public function test_every_sdk_keeps_the_same_shape_of_a_path(string $path, string $expected): void
    {
        self::assertSame($expected, Address::shapeOf($path));
    }

    /** @return iterable<string, array{string}> */
    public static function endless(): iterable
    {
        foreach (self::cases()['repeated'] as $part) {
            yield $part => [str_repeat($part, intdiv(1_000_000, strlen($part)))];
        }
        yield 'a long word' => [str_repeat('a', 1_000_000)];
        yield 'names of secrets' => [str_repeat('password', 100_000)];
        yield 'signs' => ['token'.str_repeat(' ', 1_000_000)];
        yield 'quotes that never end' => [str_repeat('token="', 100_000)];
        yield 'brackets that never end' => [str_repeat('token=[', 100_000)];
        yield 'quotes of JSON in text that never end' => [str_repeat('token=[\\"', 100_000)];
        yield 'backslashes' => [str_repeat('token=[\\', 100_000)];
        yield 'backslashes in a row' => ['token=['.str_repeat('\\', 1_000_000)];
        yield 'addresses' => [str_repeat('https://a', 100_000)];
        yield 'the end of an address' => ['https://a'.str_repeat('.', 1_000_000).'b'];
        yield 'users in an address' => [str_repeat('://a:', 100_000)];
        yield 'values of a database' => ['Duplicate entry '.str_repeat("' for key", 100_000)];
        yield 'values without an end' => [str_repeat('Value ', 100_000)];
        yield 'columns without an end' => [str_repeat('for column "', 100_000)];
        yield 'keys without an end' => [str_repeat('key violation: "', 100_000)];
        yield 'queries of Laravel' => [str_repeat(' (Connection: a', 100_000)];
    }

    #[DataProvider('endless')]
    public function test_no_text_takes_long_and_none_is_sent_whole(string $text): void
    {
        $startedAt = hrtime(true);
        $clean = Message::of(new RuntimeException($text), null);

        self::assertLessThan(50, (hrtime(true) - $startedAt) / 1e6);
        self::assertLessThanOrEqual(Secrets::MAX_LENGTH, strlen($clean));
    }

    public function test_a_text_that_php_cannot_read_to_its_end_is_not_sent(): void
    {
        // Whether it can depends on the settings of PHP
        self::assertMatchesRegularExpression('/^(tokens: )?\[Redacted\]$/', Secrets::hide('tokens: ["hunter2", '.str_repeat('[', 16_000)));
    }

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
        yield 'a query that Laravel put into the message' => [
            'SQLSTATE[HY000]: General error: 1 no such table: users (Connection: sqlite, Database: shop, SQL: select * from users where email = me@example.com)',
            'SQLSTATE[HY000]: General error: 1 no such table: users',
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

    public function test_an_address_keeps_only_the_shape_of_its_path(): void
    {
        self::assertSame('api.example.com:8443/v1/bots/:id/send', Address::of('https://me:pw@api.example.com:8443/v1/bots/abc12345678/send?x=1#y')?->target);
        self::assertSame('https://example.com', Address::of('https://example.com')?->url);
        self::assertNull(Address::of('not an address'));
    }

    /** @return iterable<string, array{string, string}> */
    public static function unreadable(): iterable
    {
        yield 'an enum' => ['"ann@example.com" is not a valid backing value for enum App\\Plan', '"?" is not a valid backing value for enum App\\Plan'];
        yield 'a number for an enum' => ['41 is not a valid backing value for enum App\\Size', '"?" is not a valid backing value for enum App\\Size'];
        yield 'a date' => [
            'DateTime::__construct(): Failed to parse time string (ann (at) home) at position 0 (a): The timezone could not be found in the database',
            'DateTime::__construct(): Failed to parse time string (?) at position 0 (?): The timezone could not be found in the database',
        ];
        yield 'a date of Carbon' => [
            "Could not parse 'ann: 4': DateTimeImmutable::__construct(): Failed to parse time string (ann: 4) at position 0 (a): The timezone could not be found in the database",
            "Could not parse '?'",
        ];
        yield 'an interval' => ['DateInterval::__construct(): Unknown or bad format (ann)', 'DateInterval::__construct(): Unknown or bad format (?)'];
    }

    #[DataProvider('unreadable')]
    public function test_a_value_that_php_could_not_read_is_not_repeated(string $message, string $expected): void
    {
        self::assertSame($expected, Message::of(new RuntimeException($message), null));
    }

    public function test_input_that_was_not_accepted_is_not_in_the_message(): void
    {
        $validator = (new Factory(new Translator(new ArrayLoader, 'en')))->make([], []);
        $validator->errors()->add('email', 'ann@example.com is taken');

        self::assertSame('The given data was invalid.', Message::of(new ValidationException($validator), null));
    }

    public function test_queries_are_taken_out_of_the_text_of_exceptions_and_the_rest_stays(): void
    {
        $query = ' (Connection: pgsql, SQL: select * from users where email in (ann@example.com))';
        $place = " in /app/Shop.php:4\nStack trace:\n#0 {main}";

        self::assertSame("A{$place}\n\nNext B{$place}", Message::withoutQuery("A{$query}{$place}\n\nNext B{$query}{$place}"));
        self::assertSame('It failed: A', Message::withoutQuery("It failed: A{$query}"));
        self::assertSame('A (Connection: closed)', Message::withoutQuery('A (Connection: closed)'));
    }

    public function test_a_very_long_text_takes_no_time_and_is_not_lost(): void
    {
        $startedAt = microtime(true);
        $text = 'It failed (Connection: pgsql, SQL: '.str_repeat('(a) in (1) ', 100_000);

        self::assertSame('It failed', Message::clean($text));
        self::assertNotSame('', Message::clean(str_repeat('(a) in (1) ', 100_000)));
        self::assertLessThan(0.2, microtime(true) - $startedAt);
    }
}
