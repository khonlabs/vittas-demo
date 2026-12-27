<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Send;

use InvalidArgumentException;
use Vitthas\Laravel\Internal\Core\Layer;
use Vitthas\Laravel\Internal\Core\Safely;

/** What an app says about itself and where its data goes. `config/vitthas.php` says what each value is. */
final class Settings
{
    /** The header that carries the key of the project. */
    public const API_KEY_HEADER = 'x-vitthas-key';

    private const DEFAULT_ENDPOINT = 'http://localhost:4318';

    /** The end of an address that someone copied with the path of one kind of data. */
    private const SIGNAL_PATH = '~/(?:v1/(?:traces|logs|metrics)/?)?$~D';

    /** @param  array<string, mixed>  $values */
    public function __construct(private readonly array $values) {}

    public function text(string $name): string
    {
        $value = $this->values[$name] ?? null;

        return is_scalar($value) ? trim((string) $value) : '';
    }

    public function isDisabled(): bool
    {
        return filter_var($this->values['disabled'] ?? false, FILTER_VALIDATE_BOOL);
    }

    /** Traces are what Vitthas is about, so only the other two can be turned off. */
    public function sends(Signal $signal): bool
    {
        return $signal === Signal::Traces
            || filter_var($this->values[$signal->value] ?? true, FILTER_VALIDATE_BOOL);
    }

    /** The address of the receiver, without a slash at its end. */
    public function endpoint(): string
    {
        $given = $this->text('endpoint');
        $endpoint = (string) preg_replace(self::SIGNAL_PATH, '', $given === '' ? self::DEFAULT_ENDPOINT : $given);
        if (! isset(parse_url($endpoint)['host'])) {
            throw new InvalidArgumentException("\"{$given}\" is not an address, such as ".self::DEFAULT_ENDPOINT);
        }

        return $endpoint;
    }

    public function apiKey(): string
    {
        $own = $this->text('api_key');

        return $own === '' ? self::pairsOf($this->text('headers'))[self::API_KEY_HEADER] ?? '' : $own;
    }

    /** @return array<string, string> */
    public function declaredAttributes(): array
    {
        return self::pairsOf($this->text('attributes'), lowercase: false);
    }

    /** What the app says about a middleware, because its name can be misleading. */
    public function layerOf(string $name): ?Layer
    {
        $declared = $this->values['layers'][$name] ?? null;
        if (! is_string($declared)) {
            return null;
        }
        $layer = Layer::tryFrom(strtolower($declared));
        if ($layer === null) {
            Safely::warn("\"{$declared}\" is not a layer. The layer of {$name} is guessed instead");
        }

        return $layer;
    }

    /**
     * Reads the format of OpenTelemetry, as in `service.version=1.2.0,team=shop`.
     *
     * @return array<string, string>
     */
    private static function pairsOf(string $text, bool $lowercase = true): array
    {
        $pairs = [];
        foreach (explode(',', $text) as $pair) {
            [$name, $value] = explode('=', $pair, 2) + [1 => ''];
            $name = trim($name);
            if ($name !== '') {
                $pairs[$lowercase ? strtolower($name) : $name] = rawurldecode(trim($value));
            }
        }

        return $pairs;
    }
}
