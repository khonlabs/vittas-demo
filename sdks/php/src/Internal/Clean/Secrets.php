<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Clean;

/**
 * Hides what is named like a secret. It cannot know about a secret that has another name.
 *
 * Anyone can ask for a long address, which then ends up in a text. So the time of every pattern has to grow with the
 * length of the text and not faster. `*+` keeps what it has read, and never tries again with less.
 */
final class Secrets
{
    /** Stands in place of a value that nobody else may read. */
    public const HIDDEN = '[Redacted]';

    /** Longer text is a payload that someone wrote down whole. Vittas keeps no more of it either. */
    public const MAX_LENGTH = 8_192;

    /** Whatever comes before or after, such as DB_PASSWORD or x-api-key. */
    private const NAME = '(?:pass(?:word|wd|phrase)|pwd|secret|token|authorization|cookie|(?:api|private|access|account)[-_]?key|credential)';

    /** Such as `": "` and `] => `. In YAML, a name with nothing behind it has other names in the lines below. */
    private const SIGN = '\\\\*+["\']?+\]?+\s*+(?>=>|[:=])(?:\s*+(?=[[{("\'\\\\])|[^\S\n]*+)';

    /** Text without an end was cut, so all of it belongs to the value. */
    private const QUOTED = '"(?:[^"\\\\]++|\\\\.)*+(?:"|\\\\?\z)|\'(?:[^\'\\\\]++|\\\\.)*+(?:\'|\\\\?\z)'
        // `\"x\"` is JSON inside of other text. A quote with more backslashes in front of it belongs to the value.
        .'|(?<!\\\\)(\\\\++["\'])(?s:.*?)(?:(?<!\\\\)\g{-1}|\z)';

    private const BRACKETS = '(?<brackets>[[{(](?:[^][(){}"\'\\\\]++|'.self::QUOTED.'|\\\\++|(?&brackets))*+(?:[])}]|\z))';

    private const WORD = '[^\s,;&)}\]]++';

    private const IN_TEXT = [
        // Who opens an address, such as `postgres://user:password@db`. The name of a user in front of a password can stay.
        // A password can have an @ or a / in it, and a number in front of a / is a port.
        '~://(?:((?:[^\s:/@"\'<>]*+:)?)[^\s/"\'<>]*|([^\s:/@"\'<>]*+:)\d*+[^\s/"\'<>][^\s"\'<>]{0,200})@~' => '://$1$2'.self::HIDDEN.'@',
        // The rest of a header is its value, as in `Cookie: theme=dark; sid=1`
        '~(?<![\w-])([\w-]*(?:authorization|cookies?)\\\\*+["\']?\s*+:\s*+)(?!\\\\*+["\']|[[{(\s])[^\r\n]++~i' => '$1'.self::HIDDEN,
        // The last value of a connection string goes on to the end of the line, as in `Server=db;Password=a b`. What has a
        // colon and a space in it is a sentence.
        '~(;\s?[\w ]{0,40}'.self::NAME.'[\w-]*+\s?=\s?)(?<!tokens=)(?<!tokens= )(?![\s"\'\\\\>])(?:[^;\n":]++|:(?! ))++(?=[;\n"]|\z)~i' => '$1'.self::HIDDEN,
        // `password: 'x'`, `"apiKey":"x"`, `token=x` and `'tokens' => ['x', 'y']`, but not `max_tokens: 512`, which counts something
        '~(?<![\w-])(?=[\w-]*?'.self::NAME.')(?![\w-]*tokens'.self::SIGN.'\d++(?!'.self::WORD.'))([\w-]++'.self::SIGN.')'
            .'(?:'.self::BRACKETS.'|'.self::QUOTED
            // Any other one goes on to the next semicolon, as in `Password=a b, c;Database=shop`
            .'|(?<==|=\s)(?:[^;\n":]|:(?! )){1,300}+(?=;\s?\w[\w ]{0,40}=)'
            .'|(?:Bearer|Basic)\s++\S++|'.self::WORD.')~is' => '$1'.self::HIDDEN,
        // A signed or an encrypted token says who someone is, whatever it is called. The first part is always JSON.
        '~(?<![\w-])eyJ[\w-]{12,}+\.[\w-]*+\.[\w-]*+(?:\.[\w-]++){0,2}+~' => self::HIDDEN,
    ];

    /**
     * Cleans text that people wrote for themselves, such as a line of a log. Long text is cut first, because cleaning
     * what is not sent would only hold up the app.
     *
     * @param  array<string, string>  $also  Patterns of other things to replace once the secrets are hidden, each with what stands there then
     */
    public static function hide(string $text, array $also = []): string
    {
        $patterns = [...self::IN_TEXT, ...$also];
        $clean = preg_replace(array_keys($patterns), array_values($patterns), substr($text, 0, 2 * self::MAX_LENGTH));

        // PHP gives up on thousands of brackets inside each other
        return substr($clean ?? self::HIDDEN, 0, self::MAX_LENGTH);
    }

    /** Whether a value with this name must not be sent. */
    public static function isSecret(string $name): bool
    {
        return preg_match('/'.self::NAME.'/i', $name) === 1;
    }
}
