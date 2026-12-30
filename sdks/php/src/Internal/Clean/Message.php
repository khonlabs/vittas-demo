<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Clean;

use GuzzleHttp\Exception\GuzzleException;
use Illuminate\Http\Client\HttpClientException;
use Illuminate\Validation\ValidationException;
use PDOException;
use Throwable;
use TypeError;
use Vittas\Laravel\Internal\Core\Code;

/** What an exception says, without the data of users and without secrets. */
final class Message
{
    private const URL_IN_TEXT = '~\bhttps?://[^\s"\'`<>]++~';

    /**
     * Such as the person who a mail server does not know. No error needs it to be understood. What has a version behind
     * the @ is a package.
     */
    private const EMAIL = ['~(?<![\w\x80-\xff.+-])[\w\x80-\xff.+-]++@(?!v?\d++\.\d)[\w\x80-\xff-]++(?:\.[\w\x80-\xff-]++)++~' => '?'];

    /** What databases, their libraries and Laravel add with the values that were sent. */
    private const DETAILS = '/(?:\n[^\S\n]*+(?:(?i:detail|where|params|\[?parameters):|(?:CONTEXT|HINT|LINE \d++):)| \(Connection: [^\n]{1,999}?, SQL: '
        // H2 and ClickHouse
        .'|; SQL statement:\n|[:.] In scope |: while executing \'?(?i:function) ).*/s';

    /** Databases repeat the value that they did not accept. It ends at the last quote, or where the text was cut. */
    private const REPEATED_VALUES = [
        // PostgreSQL
        '/((?:invalid input (?:syntax|value) for|out of range)[^:\n]{0,99}+: )"(?:.*"|.*)/s' => '$1"?"',
        '/(\bKey \([^\n]{1,500}?\)=)\((?:.*\)|.*)/s' => '$1(?)',
        '/(malformed \w++ literal: |in tsquery: )"(?:.*"|.*)/s' => '$1"?"',
        '/"[^"]*+"(?= is out of range)/' => '"?"',
        // MySQL and SQL Server
        "/(Duplicate entry |[Ii]ncorrect [^:'\n]{1,64}+: |Truncated value: |converting the \w++ value )'(?:[^']++|'(?! for (?:key|column|function) | to data type |\W{0,9}\z))*+(?:'|\z)/" => "$1'?'",
        "/(syntax to use near )'(?:.*'(?= at line )|.*)/s" => "$1'?'",
        '/(duplicate key value is )\((?:[^)]++|\)(?!\.))*+(?:\)|\z)/' => '$1(?)',
        // MongoDB
        '/(dup key: )\{(?:.*\}|.*)/s' => '$1{?}',
        // H2
        '/((?:error converting|for column "[^\n]{1,200}?":|Cannot parse "[^"\n]{1,60}" constant) )"(?:.*"|.*)/s' => '$1"?"',
        '~(key violation: "[^\n]{1,500}?\( /\* )(?:.*\)"|.*)~s' => '$1?)"',
        // ClickHouse
        "/((?:Cannot (?:parse|convert) string|Unknown element) )'(?:.*'(?= )|.*)/s" => "$1'?'",
        "/(\(parsed just )'(?:.*'\)|.*)/s" => "$1'?')",
        '/(\bValue )[^\n]{1,1000}?(?= cannot be parsed as )/' => '$1?',
        '/(Cannot (?:parse uuid|parse date here:|read floating point value here:) )(?:.*(?=: Cannot parse )|.*)/s' => '$1?',
    ];

    /** PHP and Carbon repeat what they could not read, which often comes from the caller. */
    private const UNREADABLE_VALUES = [
        '/^(?:".*"|.*)(?= is not a valid backing value for enum )/s' => '"?"',
        '/^((?:[\w\\\\]+::)?(?:\w+\(\): )?Failed to parse time string )\(.*\)( at position \d+ )\(.{1,4}?\)/s' => '$1(?)$2(?)',
        '/^((?:[\w\\\\]+::)?(?:\w+\(\): )?Unknown or bad format )\(.*\)/s' => '$1(?)',
        // What follows has the value again
        "/^(Could not parse )'.*': .*/s" => "$1'?'",
    ];

    private const MANUAL_OF_CURL = ' (see https://curl.se/libcurl/c/libcurl-errors.html)';

    /** PHP ends what it says about a wrong argument with the caller, which the stack has too and which moves with each edit. */
    private const CALLER = '/, called in .+ on line \d+$/D';

    /** PDO puts it in front of what the database or the system says. */
    private const NOT_CONNECTED = '/^SQLSTATE\[HY000\] \[\d+\] (?!.*\bfor\b)/';

    public static function of(Throwable $thrown, ?string $server): string
    {
        if ($thrown instanceof ValidationException) {
            // Its text can have what the caller sent in it. `InvalidFields` says which rules were broken.
            return 'The given data was invalid.';
        }
        $message = substr($thrown->getMessage(), 0, 2 * Secrets::MAX_LENGTH);
        if ($thrown instanceof PDOException) {
            $message = self::ofDatabase($message, $server);
        } elseif ($thrown instanceof HttpClientException || $thrown instanceof GuzzleException) {
            // The body of the answer follows
            $message = str_replace(self::MANUAL_OF_CURL, '', self::firstLine($message));
        } elseif ($thrown instanceof TypeError) {
            $message = (string) preg_replace(self::CALLER, '', $message);
        }

        return self::ofError($message);
    }

    /** What an app says about an error often repeats the error. */
    public static function ofError(string $text): string
    {
        // Secrets come first, because the end of `user:password@db.example.com` looks like an email
        return self::clean((string) preg_replace(
            [self::DETAILS, ...array_keys(self::REPEATED_VALUES), ...array_keys(self::UNREADABLE_VALUES)],
            ['', ...array_values(self::REPEATED_VALUES), ...array_values(self::UNREADABLE_VALUES)],
            substr($text, 0, 2 * Secrets::MAX_LENGTH),
        ), self::EMAIL);
    }

    /** Takes out the queries that Laravel puts into the messages of its exceptions, with the values of users in them. */
    public static function withoutQuery(string $text): string
    {
        $text = substr($text, 0, 2 * Secrets::MAX_LENGTH);
        $clean = '';
        while (($start = strpos($text, ' (Connection: ')) !== false && ($query = strpos($text, ', SQL: ', $start)) !== false) {
            $clean .= substr($text, 0, $start);
            // As text, an exception goes on with the place where it comes from
            $stack = strpos($text, "\nStack trace:\n", $query);
            $end = $stack === false ? false : strrpos(substr($text, 0, $stack), ') in ');
            $text = $end === false || $end < $query ? '' : substr($text, $end + 1);
        }

        return $clean.$text;
    }

    /**
     * Hides queries and secrets, and cleans the addresses and paths in it.
     *
     * @param  array<string, string>  $also
     */
    public static function clean(string $text, array $also = []): string
    {
        return Secrets::hide((string) preg_replace_callback(
            self::URL_IN_TEXT,
            static function (array $found) {
                $address = rtrim($found[0], '.,:;)');
                $url = Address::of($address)->url ?? Secrets::HIDDEN;

                return $url.substr($found[0], strlen($address));
            },
            self::withoutQuery(Code::withoutRoot($text)),
        ), $also);
    }

    /** The lines after the first one show the row or the query that it is about. */
    private static function ofDatabase(string $message, ?string $server): string
    {
        $line = self::firstLine($message);
        $isNameless = $server !== null && preg_match(self::NOT_CONNECTED, $line) === 1;

        return $isNameless ? "{$line}: {$server}" : $line;
    }

    private static function firstLine(string $message): string
    {
        return rtrim(explode("\n", $message, 2)[0], ": \r");
    }
}
