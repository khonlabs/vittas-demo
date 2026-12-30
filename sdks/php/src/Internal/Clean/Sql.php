<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Clean;

/**
 * Takes the values out of a query. Laravel sends most of them apart from the query,
 * and `DB::raw()` or `whereRaw()` can still have some in it.
 */
final class Sql
{
    /**
     * Longer text is an insert of many rows, or has a file in it. The rest would only cost time,
     * and is not kept anyway.
     */
    private const MAX_LENGTH = 16_384;

    /** Read from left to right, so quotes inside of text are not misread. */
    private const PARTS = [
        'space' => '\s++',
        // A comment can have others inside
        'comment' => '--[^\n]*+|(?<block>/\*(?:[^*/]++|\*(?!/)|/(?!\*)|(?&block))*+(?:\*/|\z))',
        // A query that was cut has no quote at the end
        'value' => "'(?:[^']++|'')*+(?:'|\z)|[eE]'(?:[^'\\\\]++|\\\\(?s:.|\z)|'')*+(?:'|\z)|(?<tag>\\$\w*+\\$)(?s:.*?)(?:\k<tag>|\z)",
        // Names of columns and positions of parameters, such as `total2` and `$1`
        'name' => '"[^"]*+(?:"|\z)|`[^`]*+(?:`|\z)|[A-Za-z_\x80-\xff][\w\x80-\xff]*+|[$?:@]\w++',
        'number' => '0[xXoObB][\da-fA-F_]++|\d[\d_]*+(?:\.[\d_]++)?(?:[eE][+-]?\d++)?',
    ];

    private const PARTS_OF_MYSQL = [
        'comment' => '(?:--|\#)[^\n]*+|/\*(?s:.*?)(?:\*/|\z)',
        'value' => "'(?:[^'\\\\]++|\\\\(?s:.|\z)|'')*+(?:'|\z)|\"(?:[^\"\\\\]++|\\\\(?s:.|\z)|\"\")*+(?:\"|\z)",
        'name' => '`[^`]*+(?:`|\z)|[A-Za-z_\x80-\xff][\w\x80-\xff]*+|[$?:@]\w++',
    ];

    /** `EXTRACT(HOUR FROM created_at)` uses the word FROM with a column name. */
    private const FROM_IN_FUNCTION = '/\b(?:extract|substring|trim|overlay)\s*+\([^()]*+\)/i';

    private const TABLE = '/\b(?:from|into|update|join|table)\s++(?:only\s++|if\s++(?:not\s++)?exists\s++)?([\w."`]++)/i';

    /** @var array<string, string> */
    private static array $patterns = [];

    /** Replaces every value in a query with `?`, leaving only its shape. Comments often have data in them, so they go too. */
    public static function clean(string $query, bool $isMySql): string
    {
        $shape = preg_replace_callback(
            self::$patterns[$isMySql ? 'mysql' : 'other'] ??= self::pattern($isMySql),
            static fn (array $found) => match (true) {
                ($found['value'] ?? '') !== '', ($found['number'] ?? '') !== '' => '?',
                ($found['name'] ?? '') !== '' => $found['name'],
                default => ' ',
            },
            substr($query, 0, self::MAX_LENGTH),
        );

        // Rather no query than one with its values
        return trim((string) preg_replace('/ {2,}/', ' ', $shape ?? ''));
    }

    /** The short name of a query, such as `SELECT orders`. */
    public static function summary(string $query): string
    {
        $operation = preg_match('/^\W*+(\w++)/', $query, $found) === 1 ? strtoupper($found[1]) : 'QUERY';
        $searched = (string) preg_replace(self::FROM_IN_FUNCTION, '', $query);
        if (preg_match(self::TABLE, $searched, $found) !== 1) {
            return $operation;
        }
        $path = explode('.', str_replace(['"', '`'], '', $found[1]));

        return $operation.' '.end($path);
    }

    private static function pattern(bool $isMySql): string
    {
        $parts = $isMySql ? [...self::PARTS, ...self::PARTS_OF_MYSQL] : self::PARTS;
        $groups = array_map(
            static fn (string $name, string $part) => "(?<{$name}>{$part})",
            array_keys($parts),
            $parts,
        );

        return '~'.implode('|', $groups).'~';
    }
}
