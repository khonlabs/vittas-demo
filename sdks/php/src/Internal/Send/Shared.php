<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Send;

/**
 * What the processes of an app on one machine tell each other. PHP starts from nothing with every request,
 * so without this each one would find out by itself that the receiver does not answer.
 */
final class Shared
{
    private readonly string $prefix;

    public function __construct(string $folder, string $app)
    {
        // Such as a container whose files can't be changed
        $isUsable = is_dir($folder) && is_writable($folder);
        $this->prefix = $isUsable
            ? "{$folder}/vitthas-"
            : sys_get_temp_dir().'/vitthas-'.substr(hash('sha256', $app), 0, 12).'-';
    }

    /** @return array<mixed> */
    public function read(string $name): array
    {
        $text = @file_get_contents($this->prefix.$name.'.json');
        $values = $text === false ? null : json_decode($text, true);

        return is_array($values) ? $values : [];
    }

    /** @param  array<string, mixed>  $values */
    public function write(string $name, array $values): void
    {
        $file = $this->prefix.$name.'.json';
        $new = $file.'.'.getmypid();
        // Nobody reads a file that is only half written
        if (@file_put_contents($new, json_encode($values)) !== false && ! @rename($new, $file)) {
            @unlink($new);
        }
    }
}
