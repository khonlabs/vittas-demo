import { NOTABLE_MS, startStep } from '@vittas/sdk'
import { afterTasks, traceRuns } from './storages'

/** Next.js has no span for what an app gives to `after()`. It can take long, and a step that goes on is what keeps it with its request. */
export const traceAfter = () =>
  traceRuns(
    afterTasks(),
    (task) =>
      task && startStep({ name: 'after()', layer: 'provider', native: 'after()', notableMs: NOTABLE_MS }),
  )
