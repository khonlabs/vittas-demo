import type { AlertError, LevelNotice, TrafficCondition } from '@vittas/contracts'
import {
  ALERT_METRIC_LABELS,
  count,
  describeLimit,
  duration,
  formatAlertValue,
  int,
  minutes,
  onEnvironment,
  uptimeName,
} from '@vittas/core'
import { clock, cut } from '../../message'
import { type AlertEmailProps, AlertFrame, linksOf, type LinkTo } from './alert-frame'
import { CheckStrip, ValueChart } from './charts'
import { DeployList } from './deploy-list'
import { Item, Part, Sentence, Stats, TextLink } from './layout'
import type { Tone } from './theme'

const { dateTime, time } = clock

/** Everything that Vittas knew at the moment of the alert, so people can often tell what broke without opening it */
export function LevelEmail(props: AlertEmailProps<LevelNotice>) {
  const { notice, publicUrl } = props
  const { condition } = notice.rule
  const linkTo = linksOf(notice, publicUrl)
  return (
    <AlertFrame
      {...props}
      {...stateOf(notice)}
      title={titleOf(notice)}
      at={notice.incident.start}
      summary={<Summary notice={notice} />}
    >
      {condition.metric === 'down' ? (
        <Outage notice={notice} linkTo={linkTo} />
      ) : (
        <Traffic notice={notice} condition={condition} linkTo={linkTo} />
      )}
    </AlertFrame>
  )
}

function stateOf({ event, rule: { condition }, address }: LevelNotice): { badge: string; tone: Tone } {
  if (event === 'recovered') return { badge: address ? 'Up again' : 'Back to normal', tone: 'good' }
  return { badge: address ? 'Down' : 'Firing', tone: condition.metric === 'p95' ? 'warn' : 'critical' }
}

function titleOf({ event, rule: { condition }, address }: LevelNotice) {
  if (address) return `${cut(uptimeName(address.url))} is ${event === 'firing' ? 'down' : 'up again'}`
  return event === 'firing'
    ? describeLimit(condition)
    : `${ALERT_METRIC_LABELS[condition.metric]} is back to normal`
}

const placeOf = ({ rule: { route, condition } }: LevelNotice) =>
  `${route ?? 'All routes'}${condition.metric === 'down' ? '' : onEnvironment(condition.environment)}`

function Summary({ notice }: { notice: LevelNotice }) {
  const { event, incident, address } = notice
  const { start, end } = incident
  const period = end === null ? `since ${dateTime(start)}` : `from ${dateTime(start)} to ${dateTime(end)}`
  if (address && event === 'recovered')
    return (
      <Sentence>
        It was down {period}: {address.reason}.
      </Sentence>
    )
  const isOver = event === 'firing' && end !== null
  return (
    <Sentence>
      {address?.reason ?? placeOf(notice)}, {period}.
      {isOver && (address ? ' It is up again now.' : ' It is back to normal now.')}
    </Sentence>
  )
}

/** The first number of an incident: how long it lasted, or since when it is going on */
const lengthOf = ({ start, end }: LevelNotice['incident']) =>
  end === null ? { label: 'Since', value: time(start) } : { label: 'Lasted', value: duration(end - start) }

type PartProps = { notice: LevelNotice; linkTo: LinkTo }

function Traffic({ notice, condition, linkTo }: PartProps & { condition: TrafficCondition }) {
  const { event, incident, traffic, errors, deploys } = notice
  if (!traffic) return null
  const { series, requests, affected, routes } = traffic
  const { metric, threshold, windowMinutes, routeId } = condition
  const format = (value: number) => formatAlertValue(metric, value)
  const failing = metric === 'errorRate'
  return (
    <>
      <Stats
        stats={[
          event === 'firing'
            ? { label: 'Limit', value: format(threshold), note: `over ${minutes(windowMinutes)}` }
            : lengthOf(incident),
          { label: 'Highest', value: format(incident.peak) },
          {
            label: failing ? 'Failed' : 'Too slow',
            value: int(affected),
            note: `of ${count(requests, 'request')}`,
          },
        ]}
      />
      <Part title={ALERT_METRIC_LABELS[metric]}>
        <ValueChart
          series={series}
          limit={threshold}
          limitLabel={`Limit ${format(threshold)}`}
          from={time(series[0]!.ts)}
          to={time(series.at(-1)!.ts)}
        />
      </Part>
      <Deployed deploys={deploys} linkTo={linkTo} />
      {routeId === null && routes.length > 0 && (
        <Part title={failing ? 'Routes that failed' : 'Routes that were too slow'}>
          {routes.map((route) => (
            <Item
              key={route.id}
              title={<TextLink url={linkTo(`/routes/${route.id}`)}>{route.name}</TextLink>}
              note={route.service}
              value={format(route.value)}
              valueNote={`${int(route.affected)} of ${int(route.requests)}`}
            />
          ))}
        </Part>
      )}
      {errors.length > 0 && (
        <Part title="Errors behind it">
          {errors.map((error) => (
            <Item
              key={error.fingerprint}
              title={<TextLink url={linkTo(`/errors/${error.fingerprint}`)}>{cut(error.title)}</TextLink>}
              note={whereOf(error)}
              value={`${int(error.count)}×`}
            />
          ))}
        </Part>
      )}
    </>
  )
}

function Outage({ notice: { incident, address, deploys }, linkTo }: PartProps) {
  if (!address) return null
  const { checks } = address
  const failed = checks.filter(({ up }) => !up).length
  // A rule that was just made has one check, which the title already tells about
  const hasHistory = checks.length > 1
  return (
    <>
      <Stats
        stats={[
          lengthOf(incident),
          ...(hasHistory
            ? [{ label: 'Failed', value: int(failed), note: `of the last ${count(checks.length, 'check')}` }]
            : []),
        ]}
      />
      {hasHistory && (
        <Part title="Latest checks">
          <CheckStrip checks={checks} from={time(checks[0]!.ts)} to={time(checks.at(-1)!.ts)} />
        </Part>
      )}
      <Deployed deploys={deploys} linkTo={linkTo} />
    </>
  )
}

const Deployed = (props: { deploys: LevelNotice['deploys']; linkTo: LinkTo }) => (
  <DeployList title="Deployed shortly before" {...props} />
)

const whereOf = ({ route, service, version, environment }: AlertError) =>
  [route, `${version ? `${service} ${version}` : service}${onEnvironment(environment)}`]
    .filter(Boolean)
    .join(', ')
