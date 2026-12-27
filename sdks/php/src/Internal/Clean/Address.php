<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Clean;

/** What is left of a URL without its query, its user and the ids in its path. */
final class Address
{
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
        $path = self::shapeOf($parts['path'] ?? '');
        $target = $parts['host'].($port === null ? '' : ":{$port}").$path;

        return new self(($parts['scheme'] ?? 'http').'://'.$target, $target, $parts['host'], $port);
    }

    /** Keeps only the shape of a path, because addresses of external services often contain keys. */
    private static function shapeOf(string $path): string
    {
        return implode('/', array_map(
            static fn (string $segment) => self::isVariable($segment) ? ':id' : $segment,
            explode('/', $path),
        ));
    }

    /** Parts of a path that are ids or keys, such as `/bot<token>/sendMessage`. */
    private static function isVariable(string $segment): bool
    {
        $length = strlen($segment);
        $digits = (int) preg_match_all('/\d/', $segment);

        return ($digits > 0 && ($digits === $length || $length >= 8)) || $length >= 32;
    }
}
