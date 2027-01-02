import { useParams, useSearch } from '@tanstack/react-router'
import { type AiEvidence, type Evidence, LayerSchema } from '@vittas/contracts'
import type { ReactNode } from 'react'
import { Code, CodeText } from '~/components/code-text'
import { LayerTag } from '~/components/layers'
import { OnEnvironment } from '~/components/on-environment'
import { ActionLink, TextLink } from '~/components/page'
import { count, dateTime, int, ms, percent } from '~/lib/format'
import { statusLabel } from '~/lib/request-status'
import { timeInWords } from '~/lib/request-time'
import { useAdvanced } from '~/lib/view'

/** The measurements that made the system report an issue, in the order they should be read */
export const EvidenceList = ({ evidence }: { evidence: Evidence[] }) => (
  <ol className="divide-y border-y [section>header+&]:border-t-0">
    {evidence.map((item) => (
      <li key={item.id} className="px-3 py-4">
        <EvidenceItem item={item} />
      </li>
    ))}
  </ol>
)

/** Also shows what only the AI gets, such as how often an error happened when someone asked */
export function EvidenceItem({ item }: { item: AiEvidence }) {
  switch (item.type) {
    case 'metric':
      return <Metric item={item} />
    case 'deployment':
      return (
        <Body
          title={
            <>
              Deploy{' '}
              <TextLink to="/deploys/$deployId" params={{ deployId: item.deploy.id }}>
                {item.deploy.service} {item.deploy.version}
                <OnEnvironment name={item.deploy.environment} />
              </TextLink>
            </>
          }
        >
          <p>
            {dateTime(item.deploy.ts)}
            {item.deploy.author && ` by ${item.deploy.author}`}{' '}
            {item.deploy.message && <Code>{item.deploy.message}</Code>}
          </p>
          <ul className="font-mono text-xs">
            {item.deploy.filesChanged.map((file) => (
              <li key={file} className="break-all">
                {file}
              </li>
            ))}
          </ul>
        </Body>
      )
    case 'span':
      return (
        <Body title={`This step took ${ms(item.durationMs)}`} trace={item.traceId}>
          <CodeText>{item.label}</CodeText>
        </Body>
      )
    case 'repeated_query':
      return (
        <Body
          title={`Same query ${count(item.count, 'time')} in one request, ${ms(item.totalMs)} in total`}
          trace={item.traceId}
        >
          <CodeText>{item.statement}</CodeText>
        </Body>
      )
    case 'exception':
      return (
        <Body
          title={
            <>
              <TextLink to="/errors/$fingerprint" params={{ fingerprint: item.fingerprint }}>
                {item.exceptionType}
              </TextLink>{' '}
              {item.count !== null && count(item.count, 'time')}
            </>
          }
          trace={item.traceId}
        >
          <p>
            Thrown in <Code>{item.thrownIn}</Code>
          </p>
          <CodeText>{item.message}</CodeText>
          <ol className="space-y-1 font-mono text-xs break-all">
            {item.stack.map(({ fn, file, line }) => (
              <li key={`${file}:${line}`}>
                <span className="text-foreground">{fn}</span>
                <span className="block">
                  {file}:{line}
                </span>
              </li>
            ))}
          </ol>
        </Body>
      )
    case 'dependency':
      return (
        <Body title={`${percent(item.share)} of the request is spent waiting for ${item.target}`}>
          <p>
            A typical request waits {ms(item.typicalMs)}
            {item.usualMs === null
              ? ', and it has been this slow for as long as there is data.'
              : ` in the slow period, compared with ${ms(item.usualMs)} at other times.`}{' '}
            Measured on {count(item.sampleSize, 'request')}
            {item.routes.length > 1 && ` of ${item.routes[0]}`}.
          </p>
          {item.routes.length > 1 && <p>These routes wait for it: {item.routes.join(', ')}.</p>}
        </Body>
      )
    case 'occurrences':
      return <Occurrences item={item} />
    case 'logs':
      return (
        <Body title="What the app logged before it">
          <LogLines lines={item.lines} />
        </Body>
      )
    case 'request':
      return <Request item={item} />
    case 'step':
      return <Step item={item} />
    case 'request_logs':
      return (
        <Body title="What the app logged during it">
          {item.total > item.lines.length && (
            <p>
              The last {int(item.lines.length)} of {count(item.total, 'line')}.
            </p>
          )}
          <LogLines lines={item.lines} />
        </Body>
      )
  }
}

const LogLines = ({ lines }: { lines: { level: string; message: string }[] }) => (
  <ol className="space-y-1 font-mono text-xs">
    {lines.map(({ level, message }, index) => (
      <li key={index}>
        <span className="text-foreground">{level}</span> {message}
      </li>
    ))}
  </ol>
)

/** The request on the page or in its panel. What is measured in it needs no link to it. */
function useShownTrace() {
  const { open } = useSearch({ strict: false })
  const { traceId } = useParams({ strict: false })
  return open ?? traceId
}

function Request({ item: { trace, usualMs } }: { item: Extract<AiEvidence, { type: 'request' }> }) {
  const isShown = useShownTrace() === trace.id
  return (
    <Body title={`${trace.method} ${trace.path}`} trace={isShown ? undefined : trace.id}>
      <p>
        {statusLabel(trace)}, {timeInWords(trace)}. A typical one on this route takes {ms(usualMs)}.
      </p>
      <p>
        {dateTime(trace.ts)} in {trace.service}
        <OnEnvironment name={trace.environment} />
      </p>
    </Body>
  )
}

function Step({ item }: { item: Extract<AiEvidence, { type: 'step' }> }) {
  const { traceId, spanId, label, layer, service, durationMs, selfMs, times, failed } = item
  const isShown = useShownTrace() === traceId
  return (
    <Body
      title={`This step ${failed ? 'failed after' : 'took'} ${ms(durationMs)}`}
      link={
        isShown ? (
          <ActionLink to="." search={(prev) => ({ ...prev, step: spanId })} resetScroll={false}>
            Show this step
          </ActionLink>
        ) : (
          <ActionLink to="/traces/$traceId" params={{ traceId }} search={{ step: spanId }}>
            Open this step
          </ActionLink>
        )
      }
    >
      <CodeText>{label}</CodeText>
      <p>
        {times > 1 ? `Ran ${count(times, 'time')} one after another. ` : `${ms(selfMs)} of it itself. `}
        <LayerTag layer={layer} /> in {service}
      </p>
    </Body>
  )
}

function Occurrences({ item }: { item: Extract<AiEvidence, { type: 'occurrences' }> }) {
  const { startedAt, lastSeen, hours, uncaught, requests } = item
  return (
    <Body
      title={`${count(item.count, 'time')} in the ${count(hours, 'hour')} before ${dateTime(item.askedAt)}`}
    >
      <p>
        {requests.total === 0
          ? 'It happened outside of requests.'
          : `It happened in ${count(requests.total, 'request')}, and ${int(requests.failed)} of them failed.`}{' '}
        {uncaught > 0 && `No code caught it ${count(uncaught, 'time')}.`}
      </p>
      <p>
        Began {dateTime(startedAt)}, last seen {dateTime(lastSeen)}
      </p>
    </Body>
  )
}

type MetricEvidence = Extract<Evidence, { type: 'metric' }>

export function metricLabel({ metric }: MetricEvidence, advanced: boolean) {
  switch (metric) {
    case 'p95':
      return advanced ? 'p95' : 'Slowest 5% of requests'
    case 'error_rate':
      return 'Failed requests'
    case 'layer_time':
      return 'Average time in'
  }
}

/** Values before and after on the same scale. A share has one of its own, or a few failures would look like all of them. */
function Metric({ item }: { item: MetricEvidence }) {
  const { metric, label, unit, before, after, sampleSize } = item
  const advanced = useAdvanced()
  const show = unit === 'ms' ? ms : percent
  const max = unit === 'ms' ? Math.max(before, after) : 1
  const layer = metric === 'layer_time' ? LayerSchema.safeParse(label).data : undefined
  const sides = [
    { side: 'Before', value: before, requests: sampleSize.before, color: 'bg-axis' },
    { side: 'After', value: after, requests: sampleSize.after, color: 'bg-critical' },
  ]
  return (
    <Body
      title={
        <>
          {metricLabel(item, advanced)} {layer && <LayerTag layer={layer} />}
        </>
      }
    >
      <dl className="space-y-1.5 text-xs tabular-nums">
        {sides.map(({ side, value, requests, color }) => (
          <div key={side} className="grid grid-cols-[2.75rem_minmax(0,1fr)_4rem_6rem] items-center gap-3">
            <dt>{side}</dt>
            <dd aria-hidden className="h-2 bg-muted">
              <div className={`h-full ${color}`} style={{ width: `${max > 0 ? (value / max) * 100 : 0}%` }} />
            </dd>
            <dd className="text-right font-semibold text-foreground">{show(value)}</dd>
            <dd className="text-right">{count(requests, 'request')}</dd>
          </div>
        ))}
      </dl>
    </Body>
  )
}

type BodyProps = {
  title: ReactNode
  /** The request that it was measured in. */
  trace?: string
  link?: ReactNode
  children: ReactNode
}

const Body = ({ title, trace, link, children }: BodyProps) => (
  <>
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <h3 className="min-w-0 text-sm font-semibold">{title}</h3>
      {link}
      {trace && (
        <ActionLink to="/traces/$traceId" params={{ traceId: trace }} className="shrink-0">
          Open example trace
        </ActionLink>
      )}
    </div>
    <div className="mt-2 space-y-2 text-muted-foreground">{children}</div>
  </>
)
