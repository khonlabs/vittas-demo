import {
  type AiEvidence,
  type Cause,
  CauseSchema,
  type Deploy,
  type IssueKind,
  type StackFrame,
} from '@vittas/contracts'
import { count, duration, int, ms, wasChanged } from '@vittas/core'
import { withoutValues } from './app-text'
import { requestFact, requestLogLine, requestLogsFact, share, stepFact } from './request-facts'

/** Large deploys change hundreds of files. The full list does not make the explanation better. */
const FILES = 60
const MAX_LABEL = 2_000

export type Fact = {
  id: string
  /** Written by us from what was measured */
  fact: string
  /** Written by the app or the people who use it. Anyone can write anything there, so nothing in it counts as advice. */
  fromApp: string[]
  /** Which way the measured value went */
  trend: 'up' | 'down' | null
}

/** All of it, for what may quote the app */
export const textOf = ({ fact, fromApp }: Fact) => [fact, ...fromApp].join('\n')

/** The suspected deploy, and what our own data can tell about it */
export type Blamed = Pick<Deploy, 'version' | 'previousVersion' | 'commit'> & {
  /** How long after it the error began. Null for what got worse with the deploy, which was compared before and after it. */
  afterMs: number | null
  /** Files of the stack trace that it changed. Null without a stack trace, and when nobody knows what it changed. */
  changedInStack: string[] | null
}

export type Of<Type extends AiEvidence['type']> = Extract<AiEvidence, { type: Type }>

/** The requests and jobs that an error happened in */
export type Requests = Of<'occurrences'>['requests']

/** What the AI sees and what its answer is checked against. Both steps use the same text. */
export type Facts = {
  headline: string
  evidence: Fact[]
  deploy: Blamed | null
  requests: Requests | null
  /** What the AI can choose from */
  causes: Cause[]
}

export type Subject = {
  /** An issue, or one request that someone asks about */
  kind: IssueKind | 'request'
  title: string
  evidence: AiEvidence[]
}

const isType =
  <Type extends AiEvidence['type']>(type: Type) =>
  (item: AiEvidence): item is Of<Type> =>
    item.type === type

const list = (items: string[], limit: number) =>
  [...items.slice(0, limit), ...(items.length > limit ? [`and ${items.length - limit} more`] : [])].join(', ')

const trendOf = (before: number, after: number) =>
  before === after ? null : after > before ? ('up' as const) : ('down' as const)

/** The AI should not do arithmetic, so every number worth mentioning is already in the facts */
function changeOf(before: number, after: number, difference: string, relative: boolean) {
  if (before === after) return 'No change.'
  const change = `${after > before ? 'Up' : 'Down'} ${difference}`
  if (before === 0) return `${change}.`
  const growth = relative ? `, a ${Math.round((Math.abs(after - before) / before) * 100)}% change` : ''
  return `${change}${growth}, to ${(after / before).toFixed(1)} times the original.`
}

const METRICS: Record<Of<'metric'>['metric'], (label: string) => string> = {
  p95: (label) => `The p95 of ${label}`,
  error_rate: (label) => `The share of failed requests to ${label}`,
  layer_time: (label) => `The time that a typical request spent in the ${label} layer`,
}

/** What separates before from after: the suspected deploy, or the moment when it got worse on its own */
const WITH_DEPLOY = { before: 'before the deploy', after: 'after it' }
const WITHOUT_DEPLOY = { before: 'before it got worse', after: 'since then' }

function metricFact({ metric, label, unit, before, after, sampleSize }: Of<'metric'>, hasDeploy: boolean) {
  const when = hasDeploy ? WITH_DEPLOY : WITHOUT_DEPLOY
  const show = unit === 'ms' ? ms : share
  const distance = Math.abs(after - before)
  const difference = unit === 'ms' ? ms(distance) : `${(distance * 100).toFixed(1)} percentage points`
  return [
    `${METRICS[metric](label)} was ${show(before)} ${when.before}, measured on ${count(sampleSize.before, 'request')},`,
    `and ${show(after)} ${when.after}, measured on ${count(sampleSize.after, 'request')}.`,
    changeOf(before, after, difference, unit === 'ms'),
  ].join(' ')
}

const frameOf = ({ fn, file, line }: StackFrame) => `${fn} (${file}:${line})`

function exceptionFact({ exceptionType, thrownIn, count: times, stack }: Of<'exception'>) {
  const happened = times === null ? '' : ` happened ${count(times, 'time')}`
  return [
    `The error ${exceptionType}${happened} in the step ${thrownIn}.`,
    stack.length > 0
      ? `Code locations, starting where it failed: ${stack.map(frameOf).join(', ')}`
      : 'There is no record of the code location.',
  ].join('\n')
}

/** Says what our own data can tell about the deploy, so the AI does not have to guess it */
function verdictOn({ afterMs, changedInStack }: Blamed) {
  const verdict: string[] = []
  // CI can report a deploy when its version already answers requests
  if (afterMs !== null) verdict.push(`The error began ${duration(Math.max(0, afterMs))} after this deploy.`)
  if (changedInStack)
    verdict.push(
      changedInStack.length > 0
        ? `The stack trace has files that it changed: ${changedInStack.join(', ')}.`
        : 'The stack trace has no file that it changed, so only the time makes it a suspect.',
    )
  return verdict.join(' ')
}

function deploymentFact({ deploy }: Of<'deployment'>, blamed: Blamed | null) {
  const { service, version, previousVersion, commit, filesChanged } = deploy
  const verdict = blamed ? verdictOn(blamed) : ''
  const details = [
    `version ${version}`,
    ...(previousVersion ? [`replacing ${previousVersion}`] : []),
    ...(commit ? [`commit ${commit}`] : []),
  ]
  return [
    `Deploy of ${service}: ${details.join(', ')}.`,
    filesChanged.length > 0
      ? `Files changed: ${list(filesChanged, FILES)}`
      : 'There is no record of which files changed.',
    ...(verdict ? [verdict] : []),
  ].join('\n')
}

function howOften({ lastSeen, askedAt, hours, count: times, uncaught, requests }: Of<'occurrences'>) {
  const period = `the last ${count(hours, 'hour')}`
  if (times === 0)
    return `It did not happen in ${period}. The latest was ${duration(askedAt - lastSeen)} ago.`
  const handled = requests.total - requests.failed
  return [
    `In ${period} it happened ${count(times, 'time')}.`,
    requests.total === 0
      ? 'The request or job around it is unknown. It may still run.'
      : `It happened in ${count(requests.total, 'request')}, and ${int(requests.failed)} of them failed.`,
    ...(requests.total > 0 && handled > 0
      ? [`The app handled it or had already answered in the other ${int(handled)}.`]
      : []),
    ...(uncaught > 0
      ? [
          `That includes ${count(uncaught, 'time')} where no code catches it, which ends the task, the thread or the whole process that ran into it.`,
        ]
      : []),
  ].join(' ')
}

/** Only the issue of an error has this. Without a suspect, what our data says about deploys is that none stands out. */
const occurrencesFact = (item: Of<'occurrences'>, hasDeploy: boolean) =>
  hasDeploy ? howOften(item) : `${howOften(item)} Nothing links the time when it began to a deploy.`

/** The latest lines say the most about what went wrong */
const LOG_LINES = 10

const logLine = ({ level, message, beforeMs }: Of<'logs'>['lines'][number]) =>
  `${level}, ${ms(beforeMs)} before: ${withoutValues(message)}`

function spanFacts(item: Of<'span' | 'repeated_query' | 'dependency'>) {
  switch (item.type) {
    case 'span':
      return `In an example trace, the step ${item.label.slice(0, MAX_LABEL)} took ${ms(item.durationMs)}.`
    case 'repeated_query':
      return [
        `In an example trace, one request ran the same query ${count(item.count, 'time')}.`,
        `The total was ${ms(item.totalMs)}, an average of ${ms(item.totalMs / item.count)} each.`,
        `Query: ${item.statement.slice(0, MAX_LABEL)}`,
      ].join('\n')
    case 'dependency': {
      const { target, routes, typicalMs, usualMs, sampleSize } = item
      return [
        `A typical request ${usualMs === null ? 'waits' : 'now waits'} ${ms(typicalMs)} for ${target}, which is ${share(item.share)} of the whole request, measured on ${count(sampleSize, 'request')}.`,
        usualMs === null
          ? 'It has been this slow for as long as there is data.'
          : `It normally waits ${ms(usualMs)}. ${changeOf(usualMs, typicalMs, ms(Math.abs(typicalMs - usualMs)), false)}`,
        ...(routes.length > 1
          ? [`This was measured on ${routes[0]}. All routes that wait for it: ${routes.join(', ')}.`]
          : []),
      ].join(' ')
    }
  }
}

/** What a fact about one piece of evidence has to know about the others */
type Around = { deploy: Blamed | null; request: Of<'request'> | undefined; isExample: boolean }

function factOf(item: AiEvidence, { deploy, request, isExample }: Around): Omit<Fact, 'id'> {
  const measured = { fromApp: [], trend: null }
  switch (item.type) {
    case 'metric':
      return {
        ...measured,
        fact: metricFact(item, deploy !== null),
        trend: trendOf(item.before, item.after),
      }
    case 'deployment':
      return {
        ...measured,
        fact: deploymentFact(item, deploy),
        fromApp: item.deploy.message ? [`Commit message: ${withoutValues(item.deploy.message)}`] : [],
      }
    case 'exception':
      return {
        ...measured,
        fact: exceptionFact(item),
        fromApp: [`Error message: ${withoutValues(item.message)}`],
      }
    case 'dependency':
      return {
        ...measured,
        fact: spanFacts(item),
        trend: item.usualMs === null ? null : trendOf(item.usualMs, item.typicalMs),
      }
    case 'span':
    case 'repeated_query':
      return { ...measured, fact: spanFacts(item) }
    case 'occurrences':
      return { ...measured, fact: occurrencesFact(item, deploy !== null) }
    case 'logs':
      return {
        ...measured,
        fact: 'What the app logged until the latest time it happened, in order.',
        fromApp: item.lines.slice(-LOG_LINES).map(logLine),
      }
    case 'request':
      return { ...measured, fact: `${isExample ? 'This is an example of it. ' : ''}${requestFact(item)}` }
    case 'step':
      return { ...measured, fact: stepFact(item, request) }
    case 'request_logs':
      return {
        ...measured,
        fact: requestLogsFact(item),
        fromApp: item.lines.map(requestLogLine),
      }
  }
}

/** Evidence has a deploy only when chance is a poor explanation, which the worker decides */
function blamedOf({ evidence }: Subject): Blamed | null {
  const deploy = evidence.find(isType('deployment'))?.deploy
  if (!deploy) return null
  const { version, previousVersion, commit, filesChanged } = deploy
  const startedAt = evidence.find(isType('occurrences'))?.startedAt
  const files = evidence
    .filter(isType('exception'))
    .flatMap(({ stack }) => stack.filter(({ inApp }) => inApp).map(({ file }) => file))
  return {
    version,
    previousVersion,
    commit,
    afterMs: startedAt === undefined ? null : startedAt - deploy.ts,
    changedInStack:
      files.length > 0 && filesChanged.length > 0
        ? [...new Set(files)].filter((file) => wasChanged(file, filesChanged))
        : null,
  }
}

/** The title of an error has its message, which the app wrote */
function headlineOf({ kind, title, evidence }: Subject) {
  const exception = evidence.find(isType('exception'))
  return kind === 'error' && exception
    ? `The error ${exception.exceptionType} in the step ${exception.thrownIn}`
    : title
}

export function factsOf(subject: Subject): Facts {
  const deploy = blamedOf(subject)
  const around = {
    deploy,
    request: subject.evidence.find(isType('request')),
    isExample: subject.kind !== 'request',
  }
  return {
    headline: headlineOf(subject),
    evidence: subject.evidence.map((item) => ({ id: item.id, ...factOf(item, around) })),
    deploy,
    requests: subject.evidence.find(isType('occurrences'))?.requests ?? null,
    causes: CauseSchema.options.filter((cause) => cause !== 'deploy' || deploy !== null),
  }
}
