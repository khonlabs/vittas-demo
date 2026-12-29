import { type AnyFunction, endWhenSettled, invalidFields, traceFunction } from '@vittas/sdk'
import { NATIVE } from '@vittas/semantics'
import { startHeldStep } from './held-step'
import { currentRequest } from './request'
import type { StandardSchema, Validator } from './start'

const start = () =>
  startHeldStep({
    name: 'validate input',
    layer: 'pipe',
    native: NATIVE['tanstack-start'].pipe,
    notableMs: 1,
  })

/** A Standard Schema does not throw. It returns the list of problems, and Start makes an error from it. */
const problemsIn = (result: unknown) =>
  invalidFields((field) =>
    field === 'issues' ? (result as { issues?: unknown } | undefined)?.issues : undefined,
  )

const traceSchema = ({ '~standard': schema }: StandardSchema): StandardSchema => ({
  '~standard': {
    ...schema,
    validate: (...args: unknown[]) => {
      const validate: AnyFunction = traceFunction(
        (...values: unknown[]) => schema.validate(...values) as unknown,
        start,
        (step, result) =>
          endWhenSettled(step, result, (error, value) => {
            const fields = problemsIn(value)
            step.end(error ?? (fields && (currentRequest()?.reportInvalid(fields) ?? new Error(fields))))
          }),
      )
      return validate(...args) as unknown
    },
  },
})

/** Another one in place of a validator of the app, which can belong to other functions too. Start asks for the kinds in this order. */
export function traceValidator(validator: Validator): Validator {
  if ('~standard' in validator) return traceSchema(validator)
  if ('parse' in validator)
    return { parse: traceFunction((input: unknown) => validator.parse(input) as unknown, start) }
  return typeof validator === 'function' ? traceFunction(validator, start) : validator
}
