<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Clean;

use GuzzleHttp\Exception\GuzzleException;
use Illuminate\Http\Client\HttpClientException;
use PDOException;
use Throwable;
use TypeError;
use Vitthas\Laravel\Internal\Core\Code;

/** What an exception says, without the data of users and without secrets. */
final class Message
{
    private const URL_IN_TEXT = '~\bhttps?://[^\s"\'`<>]++~';

    private const END_OF_SENTENCE = '/[.,:;)]++$/D';

    /**
     * Databases repeat the value that they did not accept, as in `Duplicate entry 'me@example.com' for key`
     * of MySQL and `invalid input syntax for type integer: "abc"` of PostgreSQL.
     */
    private const VALUE_IN_ERROR = [
        "/(?<=entry |value: |value )'.*?'(?= for (?:key|column|function))/s" => "'?'",
        '/((?:invalid input (?:syntax|value)|out of range|invalid value) [^:]*: )".*"/s' => '$1"?"',
    ];

    private const MANUAL_OF_CURL = ' (see https://curl.se/libcurl/c/libcurl-errors.html)';

    /** PHP ends what it says about a wrong argument with the caller, which the stack has too and which moves with each edit. */
    private const CALLER = '/, called in .+ on line \d+$/D';

    /** PDO puts it in front of what the database or the system says. */
    private const NOT_CONNECTED = '/^SQLSTATE\[HY000\] \[\d+\] (?!.*\bfor\b)/';

    public static function of(Throwable $thrown, ?string $server): string
    {
        $message = $thrown->getMessage();
        if ($thrown instanceof PDOException) {
            $message = self::ofDatabase($message, $server);
        } elseif ($thrown instanceof HttpClientException || $thrown instanceof GuzzleException) {
            // The body of the answer follows
            $message = str_replace(self::MANUAL_OF_CURL, '', self::firstLine($message));
        } elseif ($thrown instanceof TypeError) {
            $message = (string) preg_replace(self::CALLER, '', $message);
        }

        return self::clean($message);
    }

    /** Hides secrets, and cleans the addresses and paths in it. */
    public static function clean(string $text): string
    {
        return Secrets::hide((string) preg_replace_callback(
            self::URL_IN_TEXT,
            static function (array $found) {
                $address = (string) preg_replace(self::END_OF_SENTENCE, '', $found[0]);
                $url = Address::of($address)->url ?? Secrets::HIDDEN;

                return $url.substr($found[0], strlen($address));
            },
            Code::withoutRoot($text),
        ));
    }

    /** The lines after the first one show the row or the query that it is about. */
    private static function ofDatabase(string $message, ?string $server): string
    {
        $line = (string) preg_replace(
            array_keys(self::VALUE_IN_ERROR),
            array_values(self::VALUE_IN_ERROR),
            self::firstLine($message),
        );
        $isNameless = $server !== null && preg_match(self::NOT_CONNECTED, $line) === 1;

        return $isNameless ? "{$line}: {$server}" : $line;
    }

    private static function firstLine(string $message): string
    {
        return rtrim(explode("\n", $message, 2)[0], ": \r");
    }
}
