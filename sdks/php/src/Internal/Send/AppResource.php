<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Send;

use Illuminate\Contracts\Foundation\Application;
use Vitthas\Laravel\Internal\Core\Otlp;
use Vitthas\Laravel\Internal\Metrics\FpmPool;

/** Which app and which process the data comes from. */
final class AppResource
{
    private const VERSION = 'service.version';

    private const ENVIRONMENT = 'deployment.environment.name';

    /** In seconds. Reading all code of the app takes a few milliseconds. */
    private const RECHECK = 60;

    /**
     * What a deploy changes besides the code. When one of these is new, the code probably is too.
     */
    private const SIGNS_OF_DEPLOY = ['composer.lock', 'vendor/composer/installed.php', 'bootstrap/cache/config.php'];

    /** @return list<array{key: string, value: array<string, string|float|bool>}> */
    public static function describe(Application $app, Settings $settings, Shared $shared): array
    {
        $host = (string) gethostname();
        $name = $app->make('config')->get('app.name');
        $given = [
            'service.name' => is_string($name) ? $name : '',
            self::ENVIRONMENT => (string) $app->environment(),
            // Each process of PHP-FPM takes a part of the requests, so the pool stands for all of them
            'service.instance.id' => "{$host}:".(FpmPool::name() ?? getmypid()),
            'host.name' => $host,
            'process.runtime.name' => 'php',
            'process.runtime.version' => PHP_VERSION,
        ];
        $declared = array_filter([
            'service.name' => $settings->text('service'),
            self::VERSION => $settings->text('version'),
            self::ENVIRONMENT => $settings->text('environment'),
        ], static fn (string $value) => $value !== '');
        $values = [...$given, ...$settings->declaredAttributes(), ...$declared, 'fw.name' => 'laravel'];
        $values[self::VERSION] ??= self::versionOf($app->basePath(), $settings->text('commit'), $values[self::ENVIRONMENT], $shared);

        return Otlp::attributes(array_filter($values, static fn (string $value) => $value !== ''));
    }

    private static function versionOf(string $folder, string $commit, string $environment, Shared $shared): string
    {
        $signs = [$folder, $commit, $environment, gethostname()];
        foreach (self::SIGNS_OF_DEPLOY as $file) {
            $signs[] = @filemtime("{$folder}/{$file}");
        }
        $key = hash('sha256', serialize($signs));
        $known = $shared->read('version');
        if (($known['key'] ?? null) === $key && is_string($known['version'] ?? null) && ($known['until'] ?? 0) > time()) {
            return $known['version'];
        }
        $version = DeployedVersion::find($folder, $commit, $environment);
        $shared->write('version', ['key' => $key, 'version' => $version, 'until' => time() + self::RECHECK]);

        return $version;
    }
}
