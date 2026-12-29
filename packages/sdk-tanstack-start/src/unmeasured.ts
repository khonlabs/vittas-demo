import type * as server from './index'

/**
 * Stands for the SDK in the browser. A file with a server function is loaded there too, without the body of the function
 * but with everything around it, such as a service that goes through `traceService`. There is nothing to measure there.
 */
const asIs = <T>(value: T) => value
const nothing = () => {}

export const vittas: typeof server.vittas = asIs
export const startVittas: typeof server.startVittas = nothing
export const traceService: typeof server.traceService = asIs
export const traceQueue: typeof server.traceQueue = asIs
export const traceGraphQL: typeof server.traceGraphQL = asIs
export const traceJob: typeof server.traceJob = (_, job) => job
export const counter: typeof server.counter = () => ({ add: nothing })
export const histogram: typeof server.histogram = () => ({ record: nothing })
export const gauge: typeof server.gauge = nothing
export const flush: typeof server.flush = () => Promise.resolve()
