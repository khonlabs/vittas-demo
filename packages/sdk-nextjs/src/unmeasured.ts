import type * as measured from './index'
import type { Instrumentation, InstrumentationHooks } from './instrumentation'

/**
 * The same functions for the Edge runtime and the browser, where the SDK cannot run. Next.js builds `instrumentation.ts` and shared code
 * for them as well. Here they do nothing, so the code of the app works everywhere without asking where it is.
 */

const nothing = () => {}
const same = <T>(value: T) => value

export const vittas = (hooks: InstrumentationHooks = {}): Instrumentation => ({
  async register() {
    await hooks.register?.()
  },
  async onRequestError(...args) {
    await hooks.onRequestError?.(...args)
  },
})

export const startVittas: typeof measured.startVittas = nothing
export const flush: typeof measured.flush = async () => {}
export const traceService = same as typeof measured.traceService
export const traceQueue: typeof measured.traceQueue = same
export const traceGraphQL: typeof measured.traceGraphQL = same
export const traceJob: typeof measured.traceJob = (_, run) => run
export const counter: typeof measured.counter = () => ({ add: nothing })
export const histogram: typeof measured.histogram = () => ({ record: nothing })
export const gauge: typeof measured.gauge = nothing
