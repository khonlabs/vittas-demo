<?php

declare(strict_types=1);

namespace Vittas\Laravel\Internal\Send;

use FilesystemIterator;
use RecursiveCallbackFilterIterator;
use RecursiveDirectoryIterator;
use RecursiveIteratorIterator;
use SplFileInfo;

/**
 * What a deploy runs: the commit, or an ID made from the code of the app when there is no commit to find.
 * Laravel apps have no version of their own that people raise.
 */
final class DeployedVersion
{
    /** A host may also say something like `HEAD`, which is the same after every deploy. */
    private const COMMIT = '/^[\da-f]{7,64}$/iD';

    /** As long as GitHub and `git log --oneline` show it. */
    private const SHORT = 7;

    /** What an app is made of, and the file that says which version of each library it gets. */
    private const CODE = ['app', 'bootstrap/app.php', 'composer.lock', 'config', 'database/migrations', 'resources', 'routes'];

    /** Far more than an app has. Give up on a folder that holds other things too. */
    private const MAX_FILES = 20_000;

    private const MAX_SIZE = 10_000_000;

    public static function find(string $folder, string $commit, string $environment): string
    {
        if (preg_match(self::COMMIT, $commit) === 1) {
            return substr($commit, 0, self::SHORT);
        }
        // Every change on a developer's machine would look like a deploy
        if (! self::isDeployed($environment)) {
            return '';
        }
        $commit = self::checkedOut($folder);

        return preg_match(self::COMMIT, $commit) === 1
            ? substr($commit, 0, self::SHORT)
            : self::hashOf($folder);
    }

    private static function isDeployed(string $environment): bool
    {
        return match (strtolower($environment)) {
            'production', 'prod' => true,
            'local', 'development', 'dev', 'testing', 'test' => false,
            // Docker and Podman. PHP warns when it may not look outside of the folder of the app.
            default => @file_exists('/.dockerenv') || @file_exists('/run/.containerenv'),
        };
    }

    /** Many Laravel apps are updated with `git pull` on the server. Deployer leaves a file instead. */
    private static function checkedOut(string $folder): string
    {
        $git = "{$folder}/.git";
        $head = self::read("{$git}/HEAD");
        if (! str_starts_with($head, 'ref: ')) {
            return $head === '' ? self::read("{$folder}/REVISION") : $head;
        }
        $branch = substr($head, strlen('ref: '));
        $commit = self::read("{$git}/{$branch}");
        // Git moves branches that have not changed for a while into one file
        $isPacked = $commit === ''
            && preg_match('~^([\da-f]+) '.preg_quote($branch, '~').'$~m', self::read("{$git}/packed-refs"), $found) === 1;

        return $isPacked ? $found[1] : $commit;
    }

    private static function read(string $file): string
    {
        return is_file($file) && is_readable($file) ? trim((string) file_get_contents($file)) : '';
    }

    /** The same code gives the same ID on every machine. */
    private static function hashOf(string $folder): string
    {
        $files = [];
        foreach (self::CODE as $part) {
            $path = "{$folder}/{$part}";
            foreach (is_dir($path) ? self::filesIn($path) : array_filter([$path], is_file(...)) as $file) {
                $files[] = $file;
                if (count($files) > self::MAX_FILES) {
                    return '';
                }
            }
        }
        if ($files === []) {
            return '';
        }
        sort($files);
        $hash = hash_init('sha256');
        foreach ($files as $file) {
            if (is_readable($file) && filesize($file) <= self::MAX_SIZE) {
                hash_update($hash, substr($file, strlen($folder))."\0".filesize($file)."\0");
                hash_update_file($hash, $file);
            }
        }

        return 'build '.substr(hash_final($hash), 0, self::SHORT);
    }

    /** @return iterable<string> */
    private static function filesIn(string $folder): iterable
    {
        $visible = new RecursiveCallbackFilterIterator(
            new RecursiveDirectoryIterator($folder, FilesystemIterator::SKIP_DOTS),
            static fn (SplFileInfo $item) => ! str_starts_with($item->getFilename(), '.')
                && $item->getFilename() !== 'node_modules',
        );
        foreach (new RecursiveIteratorIterator($visible) as $item) {
            if ($item instanceof SplFileInfo && $item->isFile()) {
                yield $item->getPathname();
            }
        }
    }
}
