<?php

declare(strict_types=1);

namespace Vitthas\Laravel\Internal\Web;

use GraphQL\Language\AST\OperationDefinitionNode;
use Illuminate\Contracts\Foundation\Application;
use Nuwave\Lighthouse\Events\StartExecution;
use Vitthas\Laravel\Internal\Core\Entry;
use Vitthas\Laravel\Internal\Core\Names;
use Vitthas\Laravel\Internal\Core\Safely;

/** Every operation of Lighthouse has the same address, so the request is known by its operation. */
final class GraphQlSteps
{
    public static function watch(Application $app): void
    {
        $app->make('events')->listen(
            StartExecution::class,
            Safely::listener(static function (StartExecution $event): void {
                foreach ($event->query->definitions as $definition) {
                    if (! $definition instanceof OperationDefinitionNode) {
                        continue;
                    }
                    // One without a name is known by the field that it asks for
                    $field = $definition->selectionSet->selections[0] ?? null;
                    $name = $definition->name->value ?? $field->name->value ?? null;
                    if (is_string($name) && in_array($event->operationName, [null, $name], true)) {
                        Entry::current()?->describe("{$definition->operation} {$name}", [
                            Names::GRAPHQL_TYPE => $definition->operation,
                            Names::GRAPHQL_NAME => $name,
                        ]);

                        return;
                    }
                }
            }),
        );
    }
}
