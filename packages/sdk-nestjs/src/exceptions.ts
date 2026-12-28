import { ExceptionsHandler } from '@nestjs/core/exceptions/exceptions-handler.js'
import { failEntry, replaceMethod, safely, setError, wrapFunction } from '@vittas/sdk'

export type Class = { prototype: object }
type Filter = { exceptionMetatypes: (abstract new (...args: never[]) => unknown)[] }

/** Tells every error that nothing in the app caught, right before a filter answers it. `self` has the filters. */
const watchExceptions = (
  handler: Class,
  method: string,
  watch: (exception: unknown, self: unknown) => void,
) =>
  replaceMethod(handler.prototype, method, (original) =>
    wrapFunction(original, (call, [exception], self) => {
      safely(() => watch(exception, self))
      return call()
    }),
  )

/**
 * Like a request with status 500, work fails when an error reaches the end and nothing in the app expected that kind of error.
 * A filter for certain errors, such as `@Catch(OrderError)`, means that the app did expect them.
 * `statusOf` says what the caller gets, for protocols that do not tell what kind of error it was.
 */
export const traceExceptions = (handler: Class, method: string, statusOf?: (exception: unknown) => number) =>
  watchExceptions(handler, method, (exception, self) => {
    const chosen = (self as { filters: Filter[] }).filters.find(
      ({ exceptionMetatypes: types }) => !types.length || types.some((type) => exception instanceof type),
    )
    if (!chosen?.exceptionMetatypes.length) failEntry(exception, statusOf?.(exception))
  })

/** Over HTTP a filter decides the status, and any error can become a 404 or a 500 */
export const traceHttpExceptions = () => watchExceptions(ExceptionsHandler, 'next', setError)
