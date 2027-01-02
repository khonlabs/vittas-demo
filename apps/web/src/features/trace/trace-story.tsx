import type { TraceDetail, TraceLogs as Logs, TraceMetrics as Metrics, TraceSummary } from '@vittas/contracts'
import { hasNoAnswer } from '@vittas/core/no-answer'
import { type ReactNode, useRef, useState } from 'react'
import { RouteName, StatusCode } from '~/components/badges'
import { LayerBar, LayerLegend } from '~/components/layers'
import { OnEnvironment } from '~/components/on-environment'
import { BackLink, PageHeader, Section, TextLink } from '~/components/page'
import { Segmented } from '~/components/segmented'
import { EmptyState } from '~/components/states'
import { Button } from '~/components/ui/button'
import { Drawer, DrawerClose, DrawerContent, DrawerTitle } from '~/components/ui/drawer'
import { RequestsIcon } from '~/icons'
import { count, dateTime, ms, times } from '~/lib/format'
import { useInPanel } from '~/lib/in-panel'
import { slicesFor, totalOf } from '~/lib/layers'
import { timeParts } from '~/lib/request-time'
import {
  allRows,
  closestRow,
  endOf,
  findBottleneck,
  findNPlusOne,
  mainSteps,
  queuedJobs,
  waitAround,
  withoutAdapter,
} from '~/lib/span-tree'
import { useAdvanced } from '~/lib/view'
import { useUi } from '~/stores/ui'
import { Findings } from './findings'
import { LayerBreakdown } from './layer-breakdown'
import { StepDetail } from './step-detail'
import { TraceLogs } from './trace-logs'
import { TraceMetrics } from './trace-metrics'
import { Waterfall } from './waterfall'
import { spanOf } from './waterfall-row'

/** Only mention being slower than the median beyond this. */
const SLOW_RATIO = 1.5

type TraceStoryProps = {
  detail: TraceDetail
  /** Missing until they are read. */
  logs?: Logs
  /** Missing until they are read, and on a shared page. */
  metrics?: Metrics
  /** The span to show first. */
  step?: string
  actions?: ReactNode
  /** What to do about a request without steps, for people who can. */
  whenNotKept?: ReactNode
}

/** One request from start to end: what went wrong, where the time went, and every step it took. */
export function TraceStory({ detail, logs, metrics, step, actions, whenNotKept }: TraceStoryProps) {
  const kept = detail.spans.length > 0
  const [firstStep] = useState(step)
  return (
    <div className="@container">
      <TraceHeader {...detail} actions={actions} />
      {kept ? (
        <TraceExplorer
          // Another line of the log and an answer of the AI lead to other steps of the same request
          key={step}
          detail={detail}
          logs={logs}
          metrics={metrics}
          step={step}
          scrollsToStep={step !== undefined && step !== firstStep}
        />
      ) : (
        <SummaryOnly detail={detail} logs={logs} metrics={metrics} whenNotKept={whenNotKept} />
      )}
    </div>
  )
}

/** Streams from plain OpenTelemetry count as answered at once. When that is usual, there is nothing to compare with. */
const slowerThanUsual = ({ duration }: TraceSummary, routeP50: number) =>
  routeP50 > 0 ? duration / routeP50 : 1

const strong = (text: string) => <strong className="font-semibold text-foreground">{text}</strong>

function TraceHeader({ trace, routeP50, actions }: TraceDetail & { actions?: ReactNode }) {
  const ratio = slowerThanUsual(trace, routeP50)
  const [took, open] = timeParts(trace)
  const slower = ratio >= SLOW_RATIO && `, ${times(ratio)} the usual ${ms(routeP50)} of this route`
  return (
    <PageHeader
      back={
        <BackLink to="/requests" search={{ list: 'requests' }}>
          Requests
        </BackLink>
      }
      title={
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <RouteName
            method={trace.method}
            path={trace.path}
            className="min-w-0 text-[1em] whitespace-normal"
          />
          <StatusCode request={trace} />
        </span>
      }
      note={
        <>
          <span className="inline-block first-letter:uppercase">{took.label}</span> {strong(ms(took.time))}
          {slower}
          {(slower || open) && ','}
          {open && (
            <>
              {' '}
              then {open.label} {strong(ms(open.time))}
            </>
          )}{' '}
          on {dateTime(trace.ts)} in{' '}
          <TextLink
            to="/routes/$routeId"
            params={{ routeId: trace.routeId }}
            search={{ environment: trace.environment }}
          >
            {trace.service}
          </TextLink>
          <OnEnvironment name={trace.environment} />.
          {hasNoAnswer(trace) && ' The caller left before there was an answer.'}
        </>
      }
      actions={actions}
    />
  )
}

/** Every request is counted and summarized, but spans exist only if the policy kept them and they haven't expired. */
function SummaryOnly({
  detail: { trace },
  logs,
  metrics,
  whenNotKept,
}: Omit<TraceStoryProps, 'step' | 'actions'>) {
  return (
    <>
      {totalOf(trace.layers) > 0 && (
        <Section title="Where the time goes" note={trace.openFor !== null && UNTIL_ANSWER}>
          <LayerBar layers={trace.layers} className="h-7" />
          <LayerLegend of={[trace.layers]} />
        </Section>
      )}
      <EmptyState picture={RequestsIcon} title="Only a summary of this request was kept" action={whenNotKept}>
        Its steps were not kept by your sampling settings, or they have expired.
      </EmptyState>
      {logs && <TraceLogs trace={trace} logs={logs} />}
      {metrics && <TraceMetrics trace={trace} metrics={metrics} />}
    </>
  )
}

const UNTIL_ANSWER = 'Until the answer began.'

type TraceExplorerProps = Omit<TraceStoryProps, 'actions' | 'whenNotKept'> & {
  /** People who are already on the page may look at another part of it. */
  scrollsToStep: boolean
}

function TraceExplorer({ detail: data, logs, metrics, step, scrollsToStep }: TraceExplorerProps) {
  const traceView = useUi((s) => s.traceView)
  const setTraceView = useUi((s) => s.setTraceView)
  const { trace, spans, deploy, routeP50 } = data
  const advanced = useAdvanced()
  const [everyStep, setEveryStep] = useState(false)
  const main = mainSteps(spans, trace)
  const hidden = spans.length - main.length
  const plain = advanced && traceView === 'plain'
  const shown = plain ? withoutAdapter(spans) : advanced || everyStep ? spans : main

  const thrower = spans.find((s) => s.error)
  const nPlusOne = findNPlusOne(spans)
  const ratio = slowerThanUsual(trace, routeP50)
  // N+1 and errors explain more, so only look for a bottleneck when there is neither
  const bottleneck = thrower || nPlusOne || ratio < SLOW_RATIO ? undefined : findBottleneck(spans, trace)
  const [selectedKey, setSelectedKey] = useState(
    step ?? thrower?.id ?? nPlusOne?.key ?? bottleneck?.id ?? spans[0].id,
  )
  const selected = closestRow(selectedKey, allRows(spans), allRows(shown))
  const total = endOf(spans)
  const within =
    queuedJobs(spans)(spanOf(selected).id)?.duration ??
    waitAround(selected.kind === 'span' ? [selected.span] : selected.spans, trace)
  const [answer, open] = timeParts(trace)
  const [focusId, setFocusId] = useState<string>()
  const focus = plain ? undefined : slicesFor(advanced).find(({ id }) => id === focusId)

  const panel = useInPanel()
  const aside = useRef<HTMLElement>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const inspect = (key: string) => {
    setSelectedKey(key)
    // Without room next to the timeline, the details open over it
    if (!aside.current?.checkVisibility()) setDrawerOpen(true)
  }

  const detail = (
    <StepDetail
      row={selected}
      total={total}
      within={within}
      plain={plain}
      logs={logs?.items ?? []}
      measured={metrics?.measured ?? []}
    />
  )

  return (
    <>
      <Findings
        trace={trace}
        thrower={thrower}
        nPlusOne={nPlusOne}
        bottleneck={bottleneck}
        deploy={deploy}
        plain={plain}
        onInspect={inspect}
      />
      {totalOf(trace.layers) > 0 && (
        <LayerBreakdown
          layers={trace.layers}
          note={trace.openFor !== null && UNTIL_ANSWER}
          active={!plain}
          focus={focus?.id}
          onFocus={setFocusId}
        />
      )}
      <div className="grid items-start gap-6 @6xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Waterfall
          spans={shown}
          total={total}
          answeredAt={open && answer.time}
          plain={plain}
          selectedKey={selected.key}
          focusLayers={focus?.layers}
          scrollsToSelected={scrollsToStep}
          note={
            plain
              ? 'Only HTTP and database steps, as in a trace without an adapter.'
              : shown.length < spans.length
                ? `Steps are named as in your code. ${count(hidden, 'quick framework step')} left out.`
                : 'Steps are named as in your code.'
          }
          onSelect={setSelectedKey}
          onInspect={inspect}
          actions={
            advanced ? (
              <Segmented
                label="Steps"
                value={traceView}
                onChange={setTraceView}
                options={[
                  { value: 'framework', label: 'With adapter' },
                  { value: 'plain', label: 'Without adapter' },
                ]}
              />
            ) : (
              hidden > 0 && (
                <Button variant="outline" size="sm" onClick={() => setEveryStep(!everyStep)}>
                  {everyStep ? 'Show main steps' : 'Show every step'}
                </Button>
              )
            )
          }
        />
        <aside
          ref={aside}
          aria-label="Details of the selected step"
          className="sticky top-15 max-h-[calc(100dvh-5rem)] surface-card overflow-y-auto border @max-6xl:hidden"
        >
          {detail}
        </aside>
      </div>
      {logs && <TraceLogs trace={trace} logs={logs} onShowStep={inspect} />}
      {metrics && <TraceMetrics trace={trace} metrics={metrics} onShowStep={inspect} />}
      {/* In a panel it stays inside, so the list next to it can still be used */}
      <Drawer open={drawerOpen} onOpenChange={setDrawerOpen} modal={!panel} showSwipeHandle>
        <DrawerContent container={panel}>
          <DrawerTitle className="sr-only">Step details</DrawerTitle>
          <div className="overflow-y-auto">{detail}</div>
          <div className="border-t p-3">
            <DrawerClose render={<Button variant="outline" size="lg" className="w-full" />}>
              Close
            </DrawerClose>
          </div>
        </DrawerContent>
      </Drawer>
    </>
  )
}
