import {
  counter,
  flush,
  gauge,
  getRuntime,
  histogram,
  safely,
  start,
  startAlone,
  traceGraphQL,
  traceJob,
  traceQueue,
  traceService,
  type VittasOptions,
} from '@vittas/sdk'
import { traceActions } from './actions'
import { traceAfter } from './after'
import type { Instrumentation, InstrumentationHooks } from './instrumentation'
import { recordRequestError } from './request-errors'
import { rules } from './rules'
import { traceSpans } from './spans'

export {
  counter,
  flush,
  gauge,
  histogram,
  type Instrumentation,
  type InstrumentationHooks,
  traceGraphQL,
  traceJob,
  traceQueue,
  traceService,
  type VittasOptions,
}

/**
 * Sends every step of a Next.js app to Vittas, with its logs and metrics. Export what it returns from `instrumentation.ts`.
 *
 * ```ts
 * export const { register, onRequestError } = vittas()
 * ```
 *
 * An app that has these functions already passes them in, and they run as before.
 */
export const vittas = ({
  register,
  onRequestError,
  ...options
}: VittasOptions & InstrumentationHooks = {}): Instrumentation => ({
  async register() {
    startAlone('nextjs', options, rules)
    try {
      await register?.()
    } finally {
      // The app has set up its own OpenTelemetry by now, if it has one
      if (getRuntime()) for (const trace of [traceSpans, traceActions, traceAfter]) safely(trace)
    }
  },
  async onRequestError(error, request, context) {
    safely(() => recordRequestError(error, request.headers, context))
    await onRequestError?.(error, request, context)
  },
})

/** For processes without Next.js, such as queue workers. Use it with `traceJob`. */
export const startVittas = (options?: VittasOptions) => start('nextjs', options)
