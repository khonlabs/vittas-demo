import { useQuery } from '@tanstack/react-query'
import type { AlertRule, LevelCondition, ToldIssue } from '@vittas/contracts'
import { describeCondition, describeCounted, formatAlertValue } from '@vittas/core/alert'
import { uptimeName } from '@vittas/core/uptime'
import { cn } from 'cn'
import { useRef, useState } from 'react'
import { RouteName, ToneBadge } from '~/components/badges'
import { DeliveryNote, DeliveryProblems } from '~/components/delivery-note'
import { TextLink } from '~/components/page'
import { Button } from '~/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '~/components/ui/dialog'
import { Switch } from '~/components/ui/switch'
import { DeleteIcon, EditIcon } from '~/icons'
import { DESTINATION_ICONS } from '~/lib/destinations'
import { pageHeading } from '~/lib/focus'
import { dateTime, time } from '~/lib/format'
import { queries } from '~/lib/queries'
import { useCanEdit, useProject } from '~/lib/scope'
import { placeOf } from './conditions'
import { RuleChart } from './rule-chart'
import { EditRuleSheet } from './rule-sheet'
import { useDeleteAlert, useToggleAlert } from './use-alert-mutations'

const SHOWN = 3
const MESSAGES = { firing: 'alert', recovered: 'recovery message', newIssues: 'message' }

/** One rule: what it watches and where it sends, next to the last 24 hours. */
export function Rule({ rule }: { rule: AlertRule }) {
  const canEdit = useCanEdit()
  const { condition } = rule
  return (
    <article className="grid gap-x-12 gap-y-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div className="flex min-w-0 flex-col">
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-base leading-snug font-semibold">{rule.name}</h2>
          {canEdit && <RuleActions rule={rule} />}
        </div>
        <p className="mt-1">{describeCondition(condition)}</p>
        <Place rule={rule} />
        <ul aria-label="Sends to" className="mt-2 space-y-1 text-xs text-muted-foreground">
          {rule.destinations.map(({ id, kind, name }) => {
            const KindIcon = DESTINATION_ICONS[kind]
            return (
              <li key={id} className="flex items-start gap-1.5">
                <KindIcon className="mt-px size-3.5" />
                <span className="min-w-0">{name}</span>
              </li>
            )
          })}
        </ul>
        {rule.delivery && <DeliveryNote delivery={rule.delivery} what={MESSAGES[rule.delivery.event]} />}
        {rule.undelivered && (
          <DeliveryProblems
            delivery={rule.undelivered}
            what={`${MESSAGES[rule.undelivered.event]} of ${dateTime(rule.undelivered.at)}`}
          />
        )}
        <div className="mt-3 flex items-center gap-3 lg:mt-auto lg:pt-4">
          <RuleStatus rule={rule} />
          <span className="text-xs text-muted-foreground tabular-nums">
            <Now rule={rule} />
          </span>
        </div>
      </div>
      <div className="min-w-0">
        <div className={cn('transition-opacity', !rule.enabled && 'opacity-45')}>
          <RuleChart condition={condition} series={rule.series} />
        </div>
        {condition.metric === 'newIssue' ? (
          <ToldIssues issues={rule.issues} />
        ) : (
          <Incidents incidents={rule.incidents} metric={condition.metric} />
        )}
      </div>
    </article>
  )
}

/** Where the condition counts */
function Place({ rule: { condition, allProjects } }: { rule: AlertRule }) {
  const { slug } = useProject()
  const place = placeOf(condition)
  const { data: route } = useQuery({
    ...queries.routeName(slug, place?.routeId ?? ''),
    enabled: !!place?.routeId,
    throwOnError: false,
  })
  return (
    <p>
      {route ? (
        <RouteName method={route.method} path={route.path} />
      ) : !place ? (
        'Every address'
      ) : place.routeId ? (
        'This route has no requests anymore'
      ) : (
        'All routes'
      )}
      {allProjects && ' of all projects'}
      {/* Also in a project with one environment, because the rule can be about another one */}
      {place?.environment && ` on ${place.environment}`}
    </p>
  )
}

function RuleActions({ rule }: { rule: AlertRule }) {
  const toggle = useToggleAlert()
  return (
    <div className="flex items-center gap-1">
      <Switch
        checked={rule.enabled}
        aria-label={`Turn on ${rule.name}${rule.allProjects ? ' in all projects' : ''}`}
        onCheckedChange={(enabled) => toggle.mutate({ rule, enabled })}
      />
      <EditRuleSheet
        rule={rule}
        trigger={
          <Button variant="ghost" size="icon-lg" aria-label={`Edit ${rule.name}`}>
            <EditIcon className="text-muted-foreground" />
          </Button>
        }
      />
      <DeleteRule rule={rule} />
    </div>
  )
}

function RuleStatus({ rule: { enabled, firing, condition, current } }: { rule: AlertRule }) {
  if (!enabled) return <ToneBadge tone="neutral">Off</ToneBadge>
  if (firing) return <ToneBadge tone="critical">Firing</ToneBadge>
  if (condition.metric === 'newIssue') return <ToneBadge tone="good">On</ToneBadge>
  // No data doesn't mean all is well. The app may have stopped sending.
  if (current === null || current.verdict === 'unsure')
    return <ToneBadge tone="neutral">Not enough data</ToneBadge>
  return <ToneBadge tone="good">OK</ToneBadge>
}

/** What the rule sees at this moment, and the requests behind it */
function Now({ rule: { condition, current, allProjects } }: { rule: AlertRule }) {
  const { environments } = useProject()
  const environment = placeOf(condition)?.environment
  if (environment && !environments.includes(environment))
    return `Nothing in this project runs on ${environment}`
  if (condition.metric === 'newIssue') return null
  if (!current)
    return condition.metric === 'down' ? 'No address was checked lately' : 'No requests in this window'
  const value = `Now ${formatAlertValue(condition.metric, current.value)}`
  const counted =
    condition.metric !== 'down' && current.counted && `, ${describeCounted(condition, current.counted)}`
  // The rule also watches the other projects, and it can be firing there
  return `${value}${counted || ''}${allProjects ? ' in this project' : ''}`
}

type IncidentsProps = Pick<AlertRule, 'incidents'> & { metric: LevelCondition['metric'] }

function Incidents({ incidents, metric }: IncidentsProps) {
  if (!incidents.length)
    return <p className="mt-1 text-xs text-muted-foreground">No alerts in the last 24 hours</p>
  const rest = incidents.length - SHOWN
  return (
    <ul className="mt-1 flex flex-wrap gap-x-5 text-xs tabular-nums">
      {incidents.slice(0, SHOWN).map((i, index) => (
        // Two addresses that go down together are checked in the same minute
        <li key={`${i.start}-${index}`}>
          {i.address && <span className="font-medium wrap-anywhere">{uptimeName(i.address)} </span>}
          {i.end
            ? `${dateTime(i.start)} to ${time(i.end)}`
            : `${i.address ? 'since' : 'Since'} ${dateTime(i.start)}`}{' '}
          {metric !== 'down' && (
            <span className="text-muted-foreground">highest {formatAlertValue(metric, i.peak)}</span>
          )}
        </li>
      ))}
      {rest > 0 && <li className="text-muted-foreground">and {rest} more</li>}
    </ul>
  )
}

/** What the team really got a message about, so nobody has to look for it in a chat */
function ToldIssues({ issues }: Pick<AlertRule, 'issues'>) {
  if (!issues.length)
    return (
      <p className="mt-1 text-xs text-muted-foreground">Told nobody about an issue in the last 24 hours</p>
    )
  const rest = issues.length - SHOWN
  return (
    <ul className="mt-1 space-y-1 text-xs">
      {issues.slice(0, SHOWN).map((issue) => (
        <li key={issue.id} className="flex gap-3">
          <IssueLink issue={issue} />
          <span className="shrink-0 text-muted-foreground tabular-nums">{dateTime(issue.at)}</span>
        </li>
      ))}
      {rest > 0 && <li className="text-muted-foreground">and {rest} more</li>}
    </ul>
  )
}

/** Errors have a page of their own */
function IssueLink({ issue: { id, kind, fingerprint, title } }: { issue: ToldIssue }) {
  const className = 'min-w-0 flex-1 truncate'
  return kind === 'error' ? (
    <TextLink to="/errors/$fingerprint" params={{ fingerprint }} className={className}>
      {title}
    </TextLink>
  ) : (
    <TextLink to="/issues/$issueId" params={{ issueId: id }} className={className}>
      {title}
    </TextLink>
  )
}

function DeleteRule({ rule }: { rule: AlertRule }) {
  const remove = useDeleteAlert()
  const [open, setOpen] = useState(false)
  const confirmed = useRef(false)
  const confirm = () => {
    confirmed.current = true
    setOpen(false)
  }
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      // Delete once the dialog has closed, so the card is seen leaving and focus isn't lost with the button
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen && confirmed.current) remove.mutate(rule.id)
      }}
    >
      <DialogTrigger render={<Button variant="ghost" size="icon-lg" aria-label={`Delete ${rule.name}`} />}>
        <DeleteIcon className="text-muted-foreground" />
      </DialogTrigger>
      <DialogContent finalFocus={() => (confirmed.current ? pageHeading() : true)}>
        <DialogHeader>
          <DialogTitle>Delete {rule.name}?</DialogTitle>
          <DialogDescription>
            {rule.allProjects
              ? "This rule will stop alerting in all projects. This can't be undone."
              : "This rule will stop alerting. This can't be undone."}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" size="lg" />}>Cancel</DialogClose>
          <Button variant="destructive" size="lg" onClick={confirm}>
            Delete rule
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
