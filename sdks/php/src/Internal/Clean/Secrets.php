<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Clean;

/** Hides what is named like a secret. It cannot know about a secret that has another name. */
final class Secrets
{
    /** Stands in place of a value that nobody else may read. */
    public const HIDDEN = '[Redacted]';

    /** Whatever comes before or after, such as DB_PASSWORD or x-api-key. */
    private const NAME = '(?:pass(?:word|wd|phrase)|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|credential)';

    /** `password: 'x'`, `"apiKey":"x"`, `token=x` and `Authorization: Bearer x`. */
    private const SECRET_IN_TEXT = '/('.self::NAME.'[\w-]*+["\']?\s*+(?:=>|[:=])\s*+)(?:"[^"]*+"|\'[^\']*+\'|(?:Bearer|Basic)\s++\S++|[^\s,;&)}\]]++)/i';

    /** `tokens: 512` counts something. */
    private const COUNT = '/^tokens["\']?\s*+(?:=>|[:=])\s*+\d++$/i';

    /** The password in an address, such as `postgres://user:password@db`. */
    private const PASSWORD_IN_URL = '~(://[^\s:/@]*+:)[^\s/@]++@~';

    /** Cleans text that people wrote for themselves, such as a line of a log. */
    public static function hide(string $text): string
    {
        $text = (string) preg_replace(self::PASSWORD_IN_URL, '$1'.self::HIDDEN.'@', $text);

        return (string) preg_replace_callback(
            self::SECRET_IN_TEXT,
            static fn (array $found) => preg_match(self::COUNT, $found[0]) === 1 ? $found[0] : $found[1].self::HIDDEN,
            $text,
        );
    }

    /** Whether a value with this name must not be sent. */
    public static function isSecret(string $name): bool
    {
        return preg_match('/'.self::NAME.'/i', $name) === 1;
    }
}
