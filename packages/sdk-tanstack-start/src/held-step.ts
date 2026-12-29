import { type Measured, now, safely, startStep, type StepOptions } from '@vittas/sdk'
import { currentRequest } from './request'

/**
 * A step whose failure waits for what the caller gets, because that decides whether the app is to blame.
 * `isCalled` is for what belongs to the server function that the caller asked for.
 */
export function startHeldStep(options: StepOptions, isCalled = false): Measured | undefined {
  const step = startStep(options)
  const request = currentRequest()
  if (!step || !request) return step
  return {
    context: step.context,
    run: (fn) => step.run(fn),
    end(error, endedAt = now()) {
      if (isCalled) request.outcome = error
      if (error === undefined) return step.end(undefined, endedAt)
      safely(() => {
        const report = request.reportOf(error)
        request.fail(error, (answeredWith) => step.end(report, endedAt, answeredWith))
      })
    },
  }
}
