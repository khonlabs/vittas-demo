import type { PipeTransform } from '@nestjs/common'
import { createContextKey, trace } from '@opentelemetry/api'
import { type AnyFunction, contexts, safely, wrapFunction } from '@vittas/sdk'
import { FW } from '@vittas/semantics'

/** An error of `class-validator`, which has the value too, but that never leaves the app */
type FieldError = { property?: string; constraints?: Record<string, string>; children?: FieldError[] }

/** Enough to see what is wrong, even when every item of a long list is */
const MAX_FIELDS = 20

/** The rule that a field the class does not declare breaks. Its name comes from the caller. */
const UNDECLARED = 'whitelistValidation'

/** Positions in a list and keys of a Map are not names of fields */
const isFieldName = (property: string) => /^[A-Za-z_]\w*$/.test(property)

function* brokenRules(errors: FieldError[], path: string): Generator<string> {
  for (const { property = '', constraints = {}, children = [] } of errors) {
    const rules = Object.keys(constraints)
    if (rules.includes(UNDECLARED)) {
      yield `${path}: undeclared field`
      continue
    }
    const field = `${path}.${isFieldName(property) ? property : '*'}`
    if (rules.length) yield `${field}: ${rules.join(', ')}`
    yield* brokenRules(children, field)
  }
}

const isFieldErrors = (value: unknown): value is FieldError[] =>
  Array.isArray(value) && value.length > 0 && value.every((error) => error?.constraints || error?.children)

/** The part of the request that the pipe is checking. One pipe can check several at the same time. */
const ARGUMENT = createContextKey('vittas.argument')

function describeInvalid(errors: unknown) {
  if (!isFieldErrors(errors)) return
  const active = contexts.active()
  const fields = new Set(brokenRules(errors, String(active.getValue(ARGUMENT))))
  trace.getSpan(active)?.setAttribute(FW.invalid, [...fields].slice(0, MAX_FIELDS).join('\n'))
}

/**
 * `ValidationPipe` hands the broken rules to `exceptionFactory` to make the error, whether that is its own or the app's.
 * Returns the `transform` that calls it knowing which part of the request it is about.
 */
export function traceValidation(pipe: PipeTransform): PipeTransform['transform'] {
  const factory = Object.getOwnPropertyDescriptor(pipe, 'exceptionFactory')
  if (!factory?.writable || typeof factory.value !== 'function')
    return (value, metadata) => pipe.transform(value, metadata)
  const traced = wrapFunction(factory.value as AnyFunction, (call, [errors]) => {
    safely(() => describeInvalid(errors))
    return call()
  })
  Object.assign(pipe, { exceptionFactory: traced })
  return (value, metadata) => {
    const argument = metadata.data ? `${metadata.type}.${metadata.data}` : metadata.type
    return contexts.with(contexts.active().setValue(ARGUMENT, argument), () =>
      pipe.transform(value, metadata),
    )
  }
}
