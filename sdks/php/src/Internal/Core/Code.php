<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Core;

use Closure;
use ReflectionClass;
use ReflectionFunction;

/** Tells the code of the app apart from the libraries that it uses. */
final class Code
{
    /** The folder of the app, with a slash at its end. */
    private static string $root = '/';

    /** Can be next to the app instead of in `vendor`, when Composer links to a folder. */
    private const SDK = 'Vitthas\\Laravel\\';

    /** @var array<class-string, bool> */
    private static array $known = [];

    public static function startsAt(string $folder): void
    {
        self::$root = rtrim(strtr($folder, '\\', '/'), '/').'/';
        self::$known = [];
    }

    /** The path from the folder of the app, which is the same on every machine. */
    public static function relative(string $path): string
    {
        $path = strtr($path, '\\', '/');

        return str_starts_with($path, self::$root) ? substr($path, strlen(self::$root)) : $path;
    }

    /** A text whose paths start at the folder of the app. */
    public static function withoutRoot(string $text): string
    {
        return self::$root === '/' ? $text : str_replace(self::$root, '', $text);
    }

    /** @param  class-string  $class */
    public static function isOfApp(string $class): bool
    {
        return self::$known[$class] ??= ! str_starts_with($class, self::SDK)
            && self::isFileOfApp((string) (new ReflectionClass($class))->getFileName());
    }

    public static function isFunctionOfApp(Closure $function): bool
    {
        return self::isFileOfApp((string) (new ReflectionFunction($function))->getFileName());
    }

    private static function isFileOfApp(string $file): bool
    {
        return $file !== '' && ! str_contains('/'.self::relative($file), '/vendor/');
    }

    /**
     * The name of a class or function without the paths that PHP puts into it, as in
     * `class@anonymous<NUL>/srv/app/routes/web.php:12$0` and, since PHP 8.4, `{closure:/srv/app/routes/web.php:12}`.
     */
    public static function readable(string $name): string
    {
        return (string) preg_replace(['/\0[^\0]*?\$[0-9a-f]+/', '/\{closure:[^}]*\}/'], ['', '{closure}'], $name);
    }

    /** The name without the namespace, such as `OrderService`. */
    public static function nameOf(string $class): string
    {
        // PHP names a class without a name after the one it extends and its file
        if (str_contains($class, '@anonymous')) {
            return 'anonymous class';
        }

        return class_basename($class);
    }

    /** The namespace, such as `App\Services`. */
    public static function moduleOf(string $class): string
    {
        return str_contains($class, '@anonymous') ? '' : substr($class, 0, (int) strrpos($class, '\\'));
    }
}
