import { type Measured, now, startStep, type StepOptions } from '@vittas/sdk'
import { currentRequest } from './request'

/** A step whose failure waits for what the caller gets, because that decides whether the app is to blame */
export function startHeldStep(options: StepOptions): Measured | undefined {
  const step = startStep(options)
  const request = currentRequest()
  if (!step || !request) return step
  return {
    context: step.context,
    run: (fn) => step.run(fn),
    end(error, endedAt = now()) {
      request.outcome = error
      if (error === undefined) return step.end(undefined, endedAt)
      const report = request.reportOf(error)
      request.fail(error, (answeredWith) => step.end(report, endedAt, answeredWith))
    },
  }
}
