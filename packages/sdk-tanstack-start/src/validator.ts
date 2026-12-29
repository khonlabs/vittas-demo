import { endWhenSettled, type Measured, safely, traceFunction } from '@vittas/sdk'
import { NATIVE } from '@vittas/semantics'
import { startHeldStep } from './held-step'
import { refusalIn } from './invalid-input'
import { currentRequest } from './request'
import type { StandardSchema, Validator } from './start'

function start(): Measured | undefined {
  const request = currentRequest()
  const isCalled = request?.isInside === false
  const step = startHeldStep(
    { name: 'validate input', layer: 'pipe', native: NATIVE['tanstack-start'].pipe, notableMs: 1 },
    isCalled,
  )
  if (!step || !isCalled) return step
  return {
    context: step.context,
    run: (fn) => step.run(fn),
    end(error, endedAt) {
      safely(() => request.refuseInput(error))
      step.end(error, endedAt)
    },
  }
}

const traceSchema = ({ '~standard': schema }: StandardSchema): StandardSchema => ({
  '~standard': {
    ...schema,
    validate: traceFunction(
      (...values: unknown[]) => schema.validate(...values) as unknown,
      start,
      (step, result) =>
        endWhenSettled(step, result, (error, value) => step.end(error ?? safely(() => refusalIn(value)))),
    ),
  },
})

/** Another one in place of a validator of the app, which can belong to other functions too. Start asks for the kinds in this order. */
export function traceValidator(validator: Validator): Validator {
  if ('~standard' in validator) return traceSchema(validator)
  if ('parse' in validator)
    return { parse: traceFunction((input: unknown) => validator.parse(input) as unknown, start) }
  return typeof validator === 'function' ? traceFunction(validator, start) : validator
}
