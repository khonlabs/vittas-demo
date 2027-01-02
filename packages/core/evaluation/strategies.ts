import { fingerprintOf, groupingOf } from '../src/fingerprint'
import { parseStack } from '../src/stack'
import type { Occurrence } from './score'

type Seen = Omit<Occurrence, 'route'> & { route: string | null }

/** The method the system uses */
export const vittas = ({ app, type, message, stacktrace, route }: Seen) =>
  fingerprintOf(
    { service: app, environment: 'production' },
    groupingOf({ type, message, stack: parseStack(stacktrace), route }),
  )

const appFrames = (stacktrace: string, count: number) =>
  parseStack(stacktrace)
    .filter((frame) => frame.inApp)
    .slice(0, count)
    .map(({ fn, file }) => `${fn} @ ${file}`)

/** In a request or job that runs for long, an error is grouped before its route is known, until the request ends */
const beforeItsRoute = (occurrence: Occurrence) => vittas({ ...occurrence, route: null })

/** Common methods, to show how much the extra steps help */
export const STRATEGIES: Record<string, (occurrence: Occurrence) => string> = {
  'Type only': ({ type }) => type,
  'Type and exact message': ({ type, message }) => `${type}\n${message}`,
  'Exact stack trace': ({ stacktrace }) => stacktrace,
  'Type and every app frame': ({ type, stacktrace }) =>
    [type, ...appFrames(stacktrace, Number.POSITIVE_INFINITY)].join('\n'),
  'Type and top app frame': ({ type, stacktrace }) => [type, ...appFrames(stacktrace, 1)].join('\n'),
  'Vittas, before the route is known': beforeItsRoute,
  Vittas: vittas,
}
