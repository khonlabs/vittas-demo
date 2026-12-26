import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import type { TraceDetail, TraceSummary } from '@vitthas/contracts'
import { useState } from 'react'
import { RouteName, StatusCode } from '~/components/badges'
import { CopyButton } from '~/components/copy-button'
import { LayerBar, LayerLegend } from '~/components/layers'
import { PageHeader, Section, TextLink } from '~/components/page'
import { Segmented } from '~/components/segmented'
import { EmptyState } from '~/components/states'
import { Button } from '~/components/ui/button'
import { Drawer, DrawerClose, DrawerContent, DrawerTitle } from '~/components/ui/drawer'
import { useMediaQuery } from '~/hooks/use-media-query'
import { RequestsIcon } from '~/icons'
import { count, dateTime, ms, times } from '~/lib/format'
import { slicesFor } from '~/lib/layers'
import { queries } from '~/lib/queries'
import { useCanEdit, useScope } from '~/lib/scope'
import {
  allRows,
  closestRow,
  endOf,
  findBottleneck,
  findNPlusOne,
  mainSteps,
  queuedJobs,
  withoutAdapter,
} from '~/lib/span-tree'
import { useAdvanced } from '~/lib/view'
import { useUi } from '~/stores/ui'
import { Findings } from './findings'
import { LayerBreakdown } from './layer-breakdown'
import { StepDetail } from './span-detail'
import { TraceLogs } from './trace-logs'
import { Waterfall } from './waterfall'
import { spanOf } from './waterfall-row'

const pageRoute = getRouteApi('/_app/traces/$traceId')

/** Only mention being slower than the median beyond this. */
const SLOW_RATIO = 1.5

export function TracePage() {
  const { project } = useScope()
  const { traceId } = pageRoute.useParams()
  const { data } = useSuspenseQuery(queries.trace(project, traceId))
  return (
    <>
      <TraceHeader trace={data.trace} routeP50={data.routeP50} />
      {data.spans.length > 0 ? <TraceExplorer data={data} /> : <SummaryOnly trace={data.trace} />}
    </>
  )
}

function TraceHeader({ trace, routeP50 }: Pick<TraceDetail, 'trace' | 'routeP50'>) {
  const ratio = trace.duration / routeP50
  return (
    <PageHeader
      title={
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <RouteName method={trace.method} path={trace.path} className="text-xl" />
          <StatusCode {...trace} />
        </span>
      }
      note={
        <>
          Took <strong className="font-semibold text-foreground">{ms(trace.duration)}</strong>
          {ratio >= SLOW_RATIO && `, ${times(ratio)} the usual ${ms(routeP50)} of this route,`} on{' '}
          {dateTime(trace.ts)}
        </>
      }
      actions={
        <CopyButton text={trace.id} size="lg">
          <span className="font-mono text-xs">{trace.id.slice(0, 8)}</span>
        </CopyButton>
      }
    />
  )
}

/** Every request is counted and summarized, but spans exist only if the policy kept them and they haven't expired. */
function SummaryOnly({ trace }: { trace: TraceSummary }) {
  const canEdit = useCanEdit()
  return (
    <>
      <Section title="Where the time goes">
        <LayerBar layers={trace.layers} className="h-7" />
        <LayerLegend of={[trace.layers]} />
      </Section>
      <EmptyState
        picture={RequestsIcon}
        title="Only a summary of this request was kept"
        action={
          canEdit && (
            <TextLink to="/connect" hash="sampling">
              Choose which traces to keep
            </TextLink>
          )
        }
      >
        Its steps were not kept by your sampling settings, or they have expired.
      </EmptyState>
      <TraceLogs trace={trace} />
    </>
  )
}

function TraceExplorer({ data }: { data: TraceDetail }) {
  const traceView = useUi((s) => s.traceView)
  const setTraceView = useUi((s) => s.setTraceView)
  const { trace, spans, deploy, routeP50 } = data
  const advanced = useAdvanced()
  const [everyStep, setEveryStep] = useState(false)
  const main = mainSteps(spans)
  const hidden = spans.length - main.length
  const plain = advanced && traceView === 'plain'
  const shown = plain ? withoutAdapter(spans) : advanced || everyStep ? spans : main

  const thrower = spans.find((s) => s.error)
  const nPlusOne = findNPlusOne(spans)
  const ratio = trace.duration / routeP50
  // N+1 and errors explain more, so only look for a bottleneck when there is neither
  const bottleneck = thrower || nPlusOne || ratio < SLOW_RATIO ? null : findBottleneck(spans)
  const { step } = pageRoute.useSearch()
  const [selectedKey, setSelectedKey] = useState(
    step ?? thrower?.id ?? nPlusOne?.key ?? bottleneck?.id ?? spans[0].id,
  )
  const selected = closestRow(selectedKey, allRows(spans), allRows(shown))
  const total = endOf(spans)
  const within = (queuedJobs(spans)(spanOf(selected).id) ?? trace).duration
  const [focusId, setFocusId] = useState<string>()
  const focus = plain ? undefined : slicesFor(advanced).find(({ id }) => id === focusId)

  const wide = useMediaQuery('(min-width: 80rem)', true)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const inspect = (key: string) => {
    setSelectedKey(key)
    if (!wide) setDrawerOpen(true)
  }

  const { project } = useScope()
  const logs = useQuery(queries.traceLogs(project, trace.id)).data?.items ?? []
  const detail = <StepDetail row={selected} total={total} within={within} plain={plain} logs={logs} />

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
      <LayerBreakdown layers={trace.layers} active={!plain} focus={focus?.id} onFocus={setFocusId} />
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Waterfall
          spans={shown}
          total={total}
          plain={plain}
          selectedKey={selected.key}
          focusLayers={focus?.layers}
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
          aria-label="Details of the selected step"
          className="sticky top-20 max-h-[calc(100dvh-6rem)] overflow-y-auto border bg-card max-xl:hidden"
        >
          {detail}
        </aside>
      </div>
      <TraceLogs trace={trace} onShowStep={inspect} />
      {!wide && (
        <Drawer open={drawerOpen} onOpenChange={setDrawerOpen} showSwipeHandle>
          <DrawerContent>
            <DrawerTitle className="sr-only">Step details</DrawerTitle>
            <div className="overflow-y-auto">{detail}</div>
            <div className="border-t p-3">
              <DrawerClose render={<Button variant="outline" size="lg" className="w-full" />}>
                Close
              </DrawerClose>
            </div>
          </DrawerContent>
        </Drawer>
      )}
    </>
  )
}
