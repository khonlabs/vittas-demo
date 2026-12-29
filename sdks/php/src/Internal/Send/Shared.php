<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Send;

/**
 * What the processes of an app on one machine tell each other. PHP starts from nothing with every request,
 * so without this each one would find out by itself that the receiver does not answer.
 */
final class Shared
{
    /** In bytes. More than the SDK writes. */
    private const MAX_SIZE = 65_536;

    private readonly string $prefix;

    /** Other people on the machine can write there too. */
    private readonly bool $isPublic;

    /** @param  string  $folder  of the app, which several machines can have in common */
    public function __construct(string $folder, string $app)
    {
        // Such as a container whose files can't be changed
        $this->isPublic = ! @is_dir($folder) || ! is_writable($folder);
        $this->prefix = ! $this->isPublic
            ? "{$folder}/vittas-".self::shorten((string) gethostname()).'-'
            : sys_get_temp_dir().'/vittas-'.self::shorten($app.(function_exists('posix_geteuid') ? posix_geteuid() : '')).'-';
    }

    private static function shorten(string $text): string
    {
        return substr(hash('sha256', $text), 0, 12);
    }

    /** @return array<mixed> */
    public function read(string $name): array
    {
        $file = $this->prefix.$name.'.json';
        $isOurs = @is_file($file) && (! $this->isPublic || ! function_exists('posix_geteuid') || @fileowner($file) === posix_geteuid());
        $text = $isOurs ? @file_get_contents($file, length: self::MAX_SIZE) : false;
        $values = $text === false ? null : json_decode($text, true);

        return is_array($values) ? $values : [];
    }

    /** @param  array<string, mixed>  $values */
    public function write(string $name, array $values): void
    {
        $file = $this->prefix.$name.'.json';
        $new = $file.'.'.bin2hex(random_bytes(4));
        // Only makes a new file, so nobody can lead it to another one with a link
        $stream = @fopen($new, 'x');
        if ($stream === false) {
            return;
        }
        $isWritten = @fwrite($stream, (string) json_encode($values)) !== false;
        fclose($stream);
        // Nobody reads a file that is only half written
        if (! $isWritten || ! @rename($new, $file)) {
            @unlink($new);
        }
    }
}
