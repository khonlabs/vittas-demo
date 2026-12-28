<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Clean;

/** What is left of a URL without its query, its user and the ids in its path. */
final class Address
{
    /** Parts of a path that are ids, keys or people, such as `/bot<token>/sendMessage`. */
    private const VARIABLE = '~(?<![^/])(?:\d++|(?=[^/]*\d)[^/]{8,}+|[^/]{32,}+|(?=[^/]*@)[^/]++)(?![^/])~';

    private function __construct(
        /** Such as `https://api.bank.com/charges/:id`. */
        public readonly string $url,
        /** The same without the scheme. */
        public readonly string $target,
        public readonly string $host,
        public readonly ?int $port,
    ) {}

    /** Gives nothing for a text that is not an address. */
    public static function of(string $url): ?self
    {
        $parts = parse_url($url);
        if ($parts === false || ! isset($parts['host'])) {
            return null;
        }
        $port = $parts['port'] ?? null;
        $target = $parts['host'].($port === null ? '' : ":{$port}").self::shapeOf($parts['path'] ?? '');

        return new self(($parts['scheme'] ?? 'http').'://'.$target, $target, $parts['host'], $port);
    }

    /** Keeps only the shape of a path, because it often contains keys and what is asked for. */
    public static function shapeOf(string $path): string
    {
        return (string) preg_replace(self::VARIABLE, ':id', substr($path, 0, Secrets::MAX_LENGTH));
    }
}
