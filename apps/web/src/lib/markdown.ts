import type {
  Deploy,
  ErrorDetail,
  Evidence,
  IssueDetail,
  Log,
  StackFrame,
  TraceDetail,
  TraceLogs,
  TraceMetrics,
  TraceSummary,
} from '@vittas/contracts'
import { type Beginning, sinceDeploy, startedAt } from '@vittas/core/beginning'
import { count, ms, onEnvironment, percent } from '@vittas/core/format'
import { impactNote } from '@vittas/core/impact'
import { batchedQuery } from './batched-query'
import { KINDS } from './issue-kinds'
import { attributesText, comparedWithUsual, metricFormat, metricTitle } from './metrics'
import { statusLabel } from './request-status'
import { timeInWords } from './request-time'
import { mainSteps, type Row, sumDuration, toRows } from './span-tree'

/*
 * What a page says, as text for an issue tracker, a chat or an AI assistant.
 * Times are in UTC, because the reader can be anywhere.
 */

const TIME = 'yyyy-mm-dd hh:mm'.length
const at = (ts: number) => `${new Date(ts).toISOString().slice(0, TIME).replace('T', ' ')} UTC`

/** Text from the app can have backticks itself, so the fence is always longer than any run of them. */
function fenced(text: string, language = '') {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map(([run]) => run.length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}${language}\n${text}\n${fence}`
}

const quoted = (text: string) => text.replace(/^/gm, '> ')
const bullets = (lines: string[]) => lines.map((line) => `- ${line}`).join('\n')

/** A heading with what is below it, or nothing when there is nothing to say. */
const section = (title: string, ...parts: string[]) => {
  const body = parts.filter(Boolean)
  return body.length > 0 && [`## ${title}`, ...body].join('\n\n')
}

const page = (parts: (string | false | null | undefined)[]) => `${parts.filter(Boolean).join('\n\n')}\n`

const link = (url: string) => `[Open in Vittas](${url})`

function stackOf(frames: StackFrame[]) {
  if (frames.length === 0) return ''
  const own = frames.filter((frame) => frame.inApp)
  // Libraries rarely say anything, unless there is nothing else
  const shown = own.length > 0 ? own : frames
  const lines = shown.map(({ fn, file, line }) => `at ${fn} (${file}:${line})`)
  const hidden = frames.length - shown.length
  return fenced([...lines, ...(hidden > 0 ? [`... and ${count(hidden, 'library frame')}`] : [])].join('\n'))
}

const logLines = (logs: Log[], when: (log: Log) => string) =>
  logs.length === 0
    ? ''
    : fenced(logs.map((log) => `${when(log)}  ${log.level.toUpperCase()}  ${log.message}`).join('\n'))

const nameOf = ({ service, version, environment }: Deploy) =>
  `${service} ${version}${onEnvironment(environment)}`

/** When it started or came back. That it was soon after a deploy does not make the deploy its cause. */
function beginningOf(issue: Beginning & { lastSeen: number }, deploy: Deploy | null) {
  const { firstSeen, reopenedAt, worsenedAt, lastSeen } = issue
  return [
    `First seen ${at(firstSeen)}, last seen ${at(lastSeen)}`,
    ...(reopenedAt ? [`Came back ${at(reopenedAt)}, after it was resolved`] : []),
    ...(worsenedAt
      ? [`Requests fail because of it since ${at(worsenedAt)}. The app handled it until then`]
      : []),
    ...(deploy ? [`It started ${sinceDeploy(startedAt(issue), deploy)} ${nameOf(deploy)} was deployed`] : []),
  ]
}

const likelyCause = (deploy: Deploy | null) =>
  deploy !== null &&
  section(
    'Likely cause',
    `It started with ${nameOf(deploy)}, deployed at ${at(deploy.ts)}${
      deploy.commit ? `, commit ${deploy.commit}` : ''
    }. That is unlikely to be chance.`,
    deploy.message ? quoted(deploy.message) : '',
    deploy.filesChanged.length > 0 ? `Files it changed:\n\n${bullets(deploy.filesChanged)}` : '',
  )

export function errorMarkdown(
  { group, stack, requests, logsBefore, deployBefore }: ErrorDetail,
  url: string,
) {
  const { type, message, service, environment, method, path, routeId, thrownIn, lastSeen, suspectDeploy } =
    group
  return page([
    `# ${type}`,
    message !== '' && quoted(message),
    bullets([
      `Service: ${service}${onEnvironment(environment)}`,
      ...(routeId ? [`Route: \`${method} ${path}\``] : []),
      `Thrown in: \`${thrownIn}\``,
      `${count(group.count, 'time')} in the last 24 hours${requests.total > 0 ? `, ${count(requests.failed, 'request')} failed because of it` : ''}`,
      ...beginningOf(group, suspectDeploy ?? deployBefore),
    ]),
    impactNote(group.impact),
    section('Stack trace', stackOf(stack)),
    likelyCause(suspectDeploy),
    section(
      'Logs before it',
      logLines(logsBefore, ({ ts }) => `${ms(Math.max(0, lastSeen - ts))} before`),
    ),
    link(url),
  ])
}

const METRICS = { p95: 'Slowest 5% of requests (p95)', error_rate: 'Failed requests', layer_time: '' }

/** One piece of evidence, as an item of a list. Null when the page already says it somewhere else. */
function evidenceLine(item: Evidence): string | null {
  switch (item.type) {
    case 'metric': {
      const { metric, label, unit, before, after, sampleSize } = item
      const show = unit === 'ms' ? ms : percent
      const name = metric === 'layer_time' ? `Average time in the ${label} layer` : METRICS[metric]
      return `${name}: ${show(before)} before (${count(sampleSize.before, 'request')}), ${show(after)} after (${count(sampleSize.after, 'request')})`
    }
    case 'deployment':
      return null
    case 'span':
      return `One step took ${ms(item.durationMs)}: \`${item.label}\``
    case 'repeated_query':
      return `The same query ran ${count(item.count, 'time')} in one request, ${ms(item.totalMs)} in total: \`${item.statement}\``
    case 'exception':
      return `${item.exceptionType}${item.count === null ? '' : `, ${count(item.count, 'time')}`}, thrown in \`${item.thrownIn}\`: ${item.message}`
    case 'dependency':
      return `${percent(item.share)} of a request is spent waiting for ${item.target}. A typical request waits ${ms(item.typicalMs)}${
        item.usualMs === null ? '' : `, and ${ms(item.usualMs)} at other times`
      }.${item.routes.length > 1 ? ` Routes that wait for it: ${item.routes.join(', ')}.` : ''}`
  }
}

export function issueMarkdown(issue: IssueDetail, url: string) {
  const { kind, title, service, environment, evidence, suspectDeploy, deployBefore, recoveredAt } = issue
  const repeated = evidence.find((item) => item.type === 'repeated_query')
  const { label } = KINDS[kind]
  const { advice } = KINDS[repeated ? 'repeated_query' : kind]
  const batched = repeated && batchedQuery(repeated.statement)
  return page([
    `# ${title}`,
    bullets([
      `Kind: ${label}`,
      `Service: ${service}${onEnvironment(environment)}`,
      ...beginningOf(issue, suspectDeploy ?? deployBefore),
      ...(recoveredAt ? [`Back to normal since ${at(recoveredAt)}`] : []),
    ]),
    likelyCause(suspectDeploy),
    section('Evidence', bullets(evidence.map(evidenceLine).filter((line) => line !== null))),
    advice !== undefined &&
      section(
        'Where to start',
        advice,
        repeated && batched !== repeated.statement ? fenced(batched!, 'sql') : '',
      ),
    link(url),
  ])
}

function answerLine(trace: TraceSummary, routeP50: number) {
  // Streams of plain OpenTelemetry count as answered at once, so 0 is no usual time
  const usual = routeP50 > 0 ? ` This route usually takes ${ms(routeP50)}.` : ''
  return `Status: ${statusLabel(trace)}, ${timeInWords(trace)}.${usual}`
}

function stepLine(row: Row) {
  const [span] = row.kind === 'span' ? [row.span] : row.spans
  const sql = span.attributes['db.query.text']
  const time =
    row.kind === 'span' ? ms(span.duration) : `${ms(sumDuration(row.spans))}, ran ${row.spans.length} times`
  const failed = span.error ? ` failed with ${span.error.type}` : span.failed ? ' failed' : ''
  return `${'  '.repeat(row.depth)}- \`${sql ?? span.name}\` ${time}${failed}`
}

type Measured = Pick<TraceMetrics['measured'][number], 'name' | 'unit' | 'attributes' | 'value'>

function measuredLine(item: Measured) {
  const attributes = attributesText(item.attributes)
  return `${metricTitle(item.name)}${attributes && ` (${attributes})`}: ${metricFormat(item)(item.value)}`
}

/** What a page has next to the trace itself. Either can still be missing when someone copies the page. */
type Signals = { logs?: TraceLogs; metrics?: TraceMetrics }

export function traceMarkdown(
  { trace, spans, routeP50 }: TraceDetail,
  { logs, metrics }: Signals,
  url: string,
) {
  const { method, path, service, environment, version, ts } = trace
  const thrower = spans.find((span) => span.error)
  return page([
    `# ${method} ${path}`,
    bullets([
      answerLine(trace, routeP50),
      `Service: ${[service, version].filter(Boolean).join(' ')}${onEnvironment(environment)}`,
      `At ${at(ts)}`,
    ]),
    thrower?.error &&
      section(
        thrower.error.type,
        quoted(thrower.error.message),
        `Thrown in \`${thrower.name}\``,
        stackOf(thrower.error.stack),
      ),
    section('Steps', toRows(mainSteps(spans, trace), new Set()).map(stepLine).join('\n')),
    section(
      'Logs',
      logLines(logs?.items ?? [], (log) => ms(Math.max(0, log.ts - ts))),
    ),
    section('Measured in this request', bullets((metrics?.measured ?? []).map(measuredLine))),
    ...(metrics?.processes ?? []).map(({ service, readings }) =>
      section(
        `The process of ${service} at that time`,
        bullets(
          readings.map((reading) =>
            [measuredLine(reading), comparedWithUsual(reading).text].filter(Boolean).join('. '),
          ),
        ),
      ),
    ),
    link(url),
  ])
}
