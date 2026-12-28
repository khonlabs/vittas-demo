import type { AlertDeploy, AlertError, AlertNotice, StackFrame } from '@vittas/contracts'
import {
  ALERT_METRIC_LABELS,
  count,
  describeLimit,
  duration,
  formatAlertValue,
  int,
  minutes,
  onEnvironment,
  pageLink,
  uptimeName,
} from '@vittas/core'
import { Column, Row, Section } from 'react-email'
import { type AlertMessage, clock, cut, ERRORS_SHOWN, type Note, scopeOf } from '../../message'
import { CheckStrip, ValueChart } from './charts'
import { Facts, Item, Layout, OpenButton, Part, Sentence, Stats, TextLink, Title } from './layout'
import { BODY, BORDER, FOREGROUND, NOTE, type Tone } from './theme'

const { dateTime, time, zone } = clock

/** Makes a link to a page of the project. Null when the system does not know its own address, and in a test, whose routes don't exist. */
type LinkTo = (path: string) => string | null
type PartProps = { notice: AlertNotice; linkTo: LinkTo }

type AlertEmailProps = {
  notice: AlertNotice
  /** The same message as text, which has the page to open */
  message: AlertMessage
  publicUrl: string | undefined
  notes: Note[]
}

/** Everything that Vittas knew at the moment of the alert, so people can often tell what broke without opening it */
export function AlertEmail({ notice, message, publicUrl, notes }: AlertEmailProps) {
  const { test, project, rule } = notice
  const linkTo: LinkTo = (path) => (publicUrl && !test ? pageLink(publicUrl, path, scopeOf(notice)) : null)
  const { badge, tone } = stateOf(notice)
  const origin = {
    text: `Sent by the alert rule "${rule.name}". Times are in ${zone(notice.incident.start)}.`,
    link: 'See the alert rules',
    url: linkTo('/alerts'),
  }
  return (
    <Layout
      preview={message.lines.slice(1).join(' ')}
      place={project.name}
      tone={tone}
      notes={test ? notes : [origin, ...notes]}
    >
      <Title
        badge={badge}
        tone={tone}
        source={rule.metric === 'newError' ? undefined : rule.name}
        title={titleOf(notice)}
      >
        <Summary notice={notice} />
        {test && <Sentence>This is a test. The numbers are examples.</Sentence>}
      </Title>
      <OpenButton url={message.url}>Open in Vittas</OpenButton>
      <Details notice={notice} linkTo={linkTo} />
    </Layout>
  )
}

function stateOf({ event, rule: { metric }, errors, address }: AlertNotice): { badge: string; tone: Tone } {
  if (metric === 'newError')
    return { badge: errors.length === 1 ? 'New error' : 'New errors', tone: 'critical' }
  if (event === 'recovered') return { badge: address ? 'Up again' : 'Back to normal', tone: 'good' }
  return { badge: address ? 'Down' : 'Firing', tone: metric === 'p95' ? 'warn' : 'critical' }
}

function titleOf({ event, rule, errors, address }: AlertNotice) {
  if (address) return `${cut(uptimeName(address.url))} is ${event === 'firing' ? 'down' : 'up again'}`
  if (rule.metric === 'newError') {
    const [only] = errors
    if (only && errors.length === 1) return cut(only.type)
    return event === 'firing' ? count(errors.length, 'new error') : `${errors.length} more new errors`
  }
  return event === 'firing' ? describeLimit(rule) : `${ALERT_METRIC_LABELS[rule.metric]} is back to normal`
}

/** Where and when, below the title */
function Summary({ notice: { event, rule, incident, errors, address } }: { notice: AlertNotice }) {
  const { start, end } = incident
  const [only] = errors
  if (rule.metric === 'newError' && only && errors.length === 1)
    return <Sentence>{cut(only.message)}</Sentence>
  const period = end === null ? `since ${dateTime(start)}` : `from ${dateTime(start)} to ${dateTime(end)}`
  if (address && event === 'recovered')
    return (
      <Sentence>
        It was down {period}: {address.reason}.
      </Sentence>
    )
  const isOver = event === 'firing' && end !== null && rule.metric !== 'newError'
  return (
    <Sentence>
      {address?.reason ?? `${rule.route ?? 'All routes'}${onEnvironment(rule.environment)}`}, {period}.
      {isOver && (address ? ' It is up again now.' : ' It is back to normal now.')}
    </Sentence>
  )
}

function Details({ notice, linkTo }: PartProps) {
  switch (notice.rule.metric) {
    case 'newError':
      return <NewErrors notice={notice} linkTo={linkTo} />
    case 'down':
      return <Outage notice={notice} linkTo={linkTo} />
    case 'p95':
    case 'errorRate':
      return <Traffic notice={notice} linkTo={linkTo} />
  }
}

/** The first number of an incident: how long it lasted, or since when it is going on */
const lengthOf = ({ start, end }: AlertNotice['incident']) =>
  end === null ? { label: 'Since', value: time(start) } : { label: 'Lasted', value: duration(end - start) }

function Traffic({ notice, linkTo }: PartProps) {
  const { event, rule, incident, traffic, errors, deploys } = notice
  if (!traffic) return null
  const { series, requests, affected, routes } = traffic
  const { metric, threshold, windowMinutes } = rule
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
      <Deploys deploys={deploys} linkTo={linkTo} />
      {rule.routeId === null && routes.length > 0 && (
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
              note={placeOf(error)}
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
      <Deploys deploys={deploys} linkTo={linkTo} />
    </>
  )
}

const Deploys = ({ deploys, linkTo }: { deploys: AlertDeploy[]; linkTo: LinkTo }) =>
  deploys.length > 0 && (
    <Part title="Deployed shortly before">
      {deploys.map((deploy) => (
        <Item
          key={deploy.id}
          title={<DeployLink deploy={deploy} linkTo={linkTo} />}
          note={aboutDeploy(deploy)}
        />
      ))}
    </Part>
  )

const DeployLink = ({ deploy, linkTo }: { deploy: AlertDeploy; linkTo: LinkTo }) => (
  <>
    <TextLink url={linkTo(`/deploys/${deploy.id}`)}>
      {deploy.service} {deploy.version}
      {onEnvironment(deploy.environment)}
    </TextLink>
    {deploy.message && `: ${cut(deploy.message.split('\n')[0]!)}`}
  </>
)

const aboutDeploy = ({ previousVersion, ts, author }: AlertDeploy) =>
  [previousVersion ? `Replaced ${previousVersion} on` : 'Deployed on', dateTime(ts), author && `by ${author}`]
    .filter(Boolean)
    .join(' ')

const placeOf = ({ route, service, version, environment }: AlertError) =>
  [route, `${version ? `${service} ${version}` : service}${onEnvironment(environment)}`]
    .filter(Boolean)
    .join(', ')

function NewErrors({ notice: { incident, errors }, linkTo }: PartProps) {
  const [only] = errors
  if (only && errors.length === 1) return <OneError error={only} since={incident.start} linkTo={linkTo} />
  const rest = errors.length - ERRORS_SHOWN
  return (
    <>
      {errors.slice(0, ERRORS_SHOWN).map((error) => (
        <Section key={error.fingerprint} className="pt-7">
          <Item
            title={<TextLink url={linkTo(`/errors/${error.fingerprint}`)}>{cut(error.title)}</TextLink>}
            note={placeOf(error)}
            value={`${int(error.count)}×`}
          />
          <Stack frames={error.stack.slice(0, 1)} />
        </Section>
      ))}
      {rest > 0 && <Sentence>And {rest} more.</Sentence>}
    </>
  )
}

function OneError({ error, since, linkTo }: { error: AlertError; since: number; linkTo: LinkTo }) {
  const { route, service, version, environment, count: times, stack, suspectDeploy } = error
  return (
    <>
      <Facts
        facts={[
          ...(route ? [{ label: 'Route', value: route }] : []),
          { label: 'Service', value: `${service} ${version}` },
          { label: 'Environment', value: environment },
          { label: 'Happened', value: `${count(times, 'time')} since ${dateTime(since)}` },
        ]}
      />
      {stack.length > 0 && (
        <Part title="Where it broke">
          <Stack frames={stack} />
        </Part>
      )}
      {suspectDeploy && (
        <Part title="Likely cause">
          <Item
            title={<DeployLink deploy={suspectDeploy} linkTo={linkTo} />}
            note={aboutDeploy(suspectDeploy)}
          />
        </Part>
      )}
    </>
  )
}

/** Where the error was thrown first, then who called it. The line to open in an editor stands out. */
const Stack = ({ frames }: { frames: StackFrame[] }) => (
  <>
    {frames.map(({ fn, file, line }, index) => (
      <Row
        // Code that calls itself is in the stack several times
        key={index}
        className={`table-fixed border-0 border-b ${BORDER} ${index === 0 ? 'bg-muted dark:bg-dark-muted' : ''}`}
      >
        <Column
          className={`border-0 border-l-2 border-solid px-3 py-2 text-xs leading-[18px] break-words ${BODY} ${index === 0 ? 'border-critical dark:border-dark-critical' : 'border-transparent'}`}
        >
          <span className={`font-semibold ${FOREGROUND}`}>{fn}</span>
          <br />
          <span className={NOTE}>
            {file}:{line}
          </span>
        </Column>
      </Row>
    ))}
  </>
)
