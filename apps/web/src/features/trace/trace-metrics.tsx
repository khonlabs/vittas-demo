import { Link } from '@tanstack/react-router'
import type { TraceMetrics as Metrics, TraceSummary } from '@vittas/contracts'
import { around } from '@vittas/core/time-range'
import { List, Section, TextLink } from '~/components/page'
import { Button } from '~/components/ui/button'
import { ms } from '~/lib/format'
import {
  attributesText,
  comparedWithUsual,
  metricFormat,
  metricTitle,
  ownMetricsOf,
  runtimeMetricsOf,
} from '~/lib/metrics'

type TraceMetricsProps = {
  trace: TraceSummary
  metrics: Metrics
  /** Without this, the steps of the request were not kept. */
  onShowStep?: (id: string) => void
}

/** The numbers around this request: what its own code measured, and how the processes that handled it did. */
export const TraceMetrics = ({ trace, metrics: { measured, processes }, onShowStep }: TraceMetricsProps) => (
  <>
    <Measured trace={trace} measured={measured} onShowStep={onShowStep} />
    <Processes trace={trace} processes={processes} />
  </>
)

type MeasuredProps = Pick<TraceMetricsProps, 'trace' | 'onShowStep'> & Pick<Metrics, 'measured'>

function Measured({ trace, measured, onShowStep }: MeasuredProps) {
  if (measured.length === 0) return null
  return (
    <Section
      className="mt-section"
      title="Measured in this request"
      note="What your code counted or timed while the request ran. Open one to see it over time."
    >
      <List>
        {measured.map(({ name, service, unit, ts, spanId, attributes, value }, i) => (
          <li key={i} className="list-row flex items-center gap-4">
            <div className="min-w-0 flex-1">
              <Link
                to="/metrics/$metric"
                params={{ metric: name }}
                search={{ range: around(trace.ts), service }}
                className="row-link font-medium break-words"
              >
                {metricTitle(name)}
              </Link>
              <p className="text-xs break-words text-muted-foreground">
                {[`After ${ms(Math.max(0, ts - trace.ts))}`, attributesText(attributes)]
                  .filter(Boolean)
                  .join(', ')}
              </p>
            </div>
            {spanId && onShowStep && (
              <Button variant="outline" size="sm" className="relative" onClick={() => onShowStep(spanId)}>
                Show the step
              </Button>
            )}
            <span className="min-w-16 shrink-0 text-right font-medium tabular-nums">
              {metricFormat({ name, unit })(value)}
            </span>
          </li>
        ))}
      </List>
    </Section>
  )
}

/** A slow request can't tell that the whole process was short of something. */
function Processes({ trace, processes }: Pick<TraceMetricsProps, 'trace'> & Pick<Metrics, 'processes'>) {
  if (processes.length === 0) return null
  const only = processes.length === 1
  return (
    <Section
      className="mt-section"
      title={only ? 'The process at that time' : 'The processes at that time'}
      note={`What ${only ? 'it' : 'each one'} measured about itself while the request ran, next to what is usual for its service.`}
    >
      <List>
        {processes.map((process) => (
          <Process key={`${process.service} ${process.instance}`} trace={trace} {...process} />
        ))}
      </List>
    </Section>
  )
}

type ProcessProps = Pick<TraceMetricsProps, 'trace'> & Metrics['processes'][number]

function Process({ trace, service, instance, readings }: ProcessProps) {
  const sameName = Map.groupBy(readings, ({ name }) => name)
  return (
    <li className="list-row grid gap-x-6 gap-y-4 @4xl:grid-cols-[12rem_minmax(0,1fr)]">
      <div className="min-w-0">
        <h3 className="font-medium break-words">{service}</h3>
        <p className="text-xs break-words text-muted-foreground">{instance}</p>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-4 text-xs @lg:grid-cols-3 @6xl:grid-cols-5">
        {[...runtimeMetricsOf(readings), ...ownMetricsOf(readings)].map((reading) => {
          const { high, text } = comparedWithUsual(reading)
          const attributes = attributesText(reading.attributes)
          return (
            <div key={`${reading.name} ${attributes}`} className="min-w-0">
              <dt className="break-words">
                <TextLink
                  to="/metrics/$metric"
                  params={{ metric: reading.name }}
                  search={{ range: around(trace.ts), service }}
                >
                  {metricTitle(reading.name)}
                </TextLink>
                {/* A single database needs no name */}
                {sameName.get(reading.name)!.length > 1 && (
                  <span className="block text-muted-foreground">{attributes}</span>
                )}
              </dt>
              <dd className="mt-1 tabular-nums">
                <span className="block text-sm font-medium">{metricFormat(reading)(reading.value)}</span>
                <span className={high ? 'font-medium text-warn-ink' : 'text-muted-foreground'}>{text}</span>
              </dd>
            </div>
          )
        })}
      </dl>
    </li>
  )
}
