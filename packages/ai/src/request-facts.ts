import type { AiEvidence } from '@vittas/contracts'
import { count, hasNoAnswer, int, ms } from '@vittas/core'
import { withoutValues } from './app-text'

/* What the AI reads about one request or job: how it ended, the steps it took and what it logged */

type Request = Extract<AiEvidence, { type: 'request' }>
type Step = Extract<AiEvidence, { type: 'step' }>
type LogLine = Extract<AiEvidence, { type: 'request_logs' }>['lines'][number]

const MAX_LABEL = 2_000
/** Rounding may put a step just past the moment that the request ended with */
const ROUNDING_MS = 1

/** One decimal, so a change from 15.8% to 16.3% can be told */
export const share = (ratio: number) => `${Number((ratio * 100).toFixed(1))}%`

function outcomeOf({ status, failed, method, duration, openFor }: Request['trace']) {
  const took = ms(duration)
  if (hasNoAnswer({ status, failed, method })) return `The caller left after ${took}, before it was answered.`
  const how = failed ? 'It failed' : method === 'JOB' ? 'It succeeded' : 'It was answered'
  return [
    `${how}${status === null ? '' : ` with status ${status}`} after ${took}.`,
    ...(openFor === null ? [] : [`The answer is a stream, which stayed open for ${ms(openFor)} more.`]),
  ].join(' ')
}

/** The AI should not do arithmetic, so how much slower it was is already in the fact */
function comparedToUsual({ trace: { duration }, usualMs }: Request) {
  if (usualMs <= 0) return 'Nothing is known about how long its route usually takes.'
  return `Half of the requests to its route took ${ms(usualMs)} or less in the 24 hours before it, and this one took ${(duration / usualMs).toFixed(1)} times as long.`
}

export function requestFact(request: Request) {
  const { otherSteps } = request
  const { method, path, service, environment, version, duration, layers } = request.trace
  const ran = [`service ${service}`, `environment ${environment}`, ...(version ? [`version ${version}`] : [])]
  const times = Object.entries(layers)
    .toSorted(([, a], [, b]) => b - a)
    .map(([layer, time]) => `${layer} ${ms(time)}${duration > 0 ? ` (${share(time / duration)})` : ''}`)
  return [
    `The ${method === 'JOB' ? 'job' : 'request'} ${method} ${path} ran in ${ran.join(', ')}.`,
    outcomeOf(request.trace),
    comparedToUsual(request),
    ...(times.length > 0 ? [`Own time of the steps by layer: ${times.join(', ')}.`] : []),
    ...(otherSteps > 0
      ? [
          `${count(otherSteps, 'step')} that took less time ${otherSteps === 1 ? 'is' : 'are'} not in the evidence.`,
        ]
      : []),
  ].join(' ')
}

/** A step that goes on after the answer, or ran from a queue, is no share of what the caller waited for */
function shareOf({ startMs, durationMs, queued }: Step, request: Request | undefined) {
  const waited = request?.trace.duration ?? 0
  const isPart = waited > 0 && !queued && startMs + durationMs <= waited + ROUNDING_MS
  return isPart ? `, ${share(durationMs / waited)} of the request` : ''
}

function nameOf({ label, isQuery, layer, native, service, inside }: Step) {
  const where = inside === null ? '' : `, inside the step ${inside.slice(0, MAX_LABEL)}`
  return isQuery
    ? `A query of ${service}${where}`
    : `The step ${label.slice(0, MAX_LABEL)}${native ? ` (${native})` : ''} in the ${layer} layer of ${service}${where}`
}

function timeOf(step: Step, request: Request | undefined) {
  const { startMs, durationMs, selfMs, times } = step
  const took = `${ms(durationMs)}${shareOf(step, request)}`
  const began = `began ${ms(startMs)} after the start`
  if (times > 1)
    return `It ${began} and ran ${count(times, 'time')} one after another, ${ms(durationMs)} in total and an average of ${ms(durationMs / times)} each.`
  const own = ms(selfMs) === ms(durationMs) ? '' : ` Its own work was ${ms(selfMs)} of that.`
  return `It ${began} and took ${took}.${own}`
}

export function stepFact(step: Step, request: Request | undefined) {
  const { label, isQuery, queued, failed, status } = step
  return [
    `${nameOf(step)}.`,
    timeOf(step, request),
    ...(queued ? ['It came from a queue, so the request did not wait for it.'] : []),
    ...(status === null ? [] : [`It was answered with status ${status}.`]),
    ...(failed ? ['It failed.'] : []),
    ...(isQuery ? [`Query: ${label.slice(0, MAX_LABEL)}`] : []),
  ].join(' ')
}

export const requestLogLine = ({ level, message, afterMs }: LogLine) =>
  `${level}, ${ms(Math.max(0, afterMs))} after the start: ${withoutValues(message)}`

export function requestLogsFact({ lines, total }: Extract<AiEvidence, { type: 'request_logs' }>) {
  const shown = lines.length < total ? `The last ${int(lines.length)} of ${count(total, 'line')}` : 'All'
  return `${shown} that the app logged during the request, in order.`
}
