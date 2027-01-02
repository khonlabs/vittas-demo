import type { AlertRule } from '@vittas/contracts'
import { describeCondition, formatAlertValue } from '@vittas/core/alert'
import { cn } from 'cn'
import { useRef, useState } from 'react'
import { RouteName, ToneBadge } from '~/components/badges'
import { DeliveryNote, DeliveryProblems } from '~/components/delivery-note'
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
import { useCanEdit, useProject } from '~/lib/scope'
import { RuleChart } from './rule-chart'
import { EditRuleSheet } from './rule-sheet'
import { useDeleteAlert, useToggleAlert } from './use-alert-mutations'

const INCIDENTS_SHOWN = 3
const EVENTS = { firing: 'alert', recovered: 'recovery message' }

/** One rule: what it watches and where it sends, next to the last 24 hours against its limit. */
export function Rule({ rule }: { rule: AlertRule }) {
  const canEdit = useCanEdit()
  const { routes, environments } = useProject()
  const route = routes.find((r) => r.id === rule.routeId)
  const isElsewhere = rule.environment !== null && !environments.includes(rule.environment)
  return (
    <article className="grid gap-x-12 gap-y-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div className="flex min-w-0 flex-col">
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-base leading-snug font-semibold">{rule.name}</h2>
          {canEdit && <RuleActions rule={rule} />}
        </div>
        <p className="mt-1">{describeCondition(rule)}</p>
        <p>
          {route ? (
            <RouteName method={route.method} path={route.path} />
          ) : rule.routeId ? (
            'This route has no requests anymore'
          ) : rule.metric === 'down' ? (
            'Every address'
          ) : (
            'All routes'
          )}
          {rule.allProjects && ' of all projects'}
          {/* Also in a project with one environment, because the rule can be about another one */}
          {rule.environment !== null && ` on ${rule.environment}`}
        </p>
        <ul aria-label="Sends to" className="mt-2 space-y-1 text-xs text-muted-foreground">
          {rule.destinations.map(({ id, kind, name }) => {
            const KindIcon = DESTINATION_ICONS[kind]
            return (
              <li key={id} className="flex items-start gap-1.5">
                <KindIcon className="mt-px size-3.5" />
                <span className="min-w-0 break-words">{name}</span>
              </li>
            )
          })}
        </ul>
        {rule.delivery && <DeliveryNote delivery={rule.delivery} what={EVENTS[rule.delivery.event]} />}
        {rule.undelivered && (
          <DeliveryProblems
            delivery={rule.undelivered}
            what={`${EVENTS[rule.undelivered.event]} of ${dateTime(rule.undelivered.at)}`}
          />
        )}
        <div className="mt-3 flex items-center gap-3 lg:mt-auto lg:pt-4">
          <RuleStatus rule={rule} />
          <span className="text-xs text-muted-foreground tabular-nums">
            {rule.current === null
              ? rule.metric === 'down'
                ? 'No address was checked lately'
                : isElsewhere
                  ? `Nothing in this project runs on ${rule.environment}`
                  : 'Too few requests in this window'
              : `Now ${formatAlertValue(rule.metric, rule.current)}`}
          </span>
        </div>
      </div>
      <div className="min-w-0">
        <div className={cn('transition-opacity', !rule.enabled && 'opacity-45')}>
          <RuleChart rule={rule} series={rule.series} />
        </div>
        <Incidents rule={rule} />
      </div>
    </article>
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

function RuleStatus({ rule }: { rule: AlertRule }) {
  if (!rule.enabled) return <ToneBadge tone="neutral">Off</ToneBadge>
  if (rule.firing) return <ToneBadge tone="critical">Firing</ToneBadge>
  // No data doesn't mean all is well. The app may have stopped sending.
  if (rule.current === null) return <ToneBadge tone="neutral">Not enough data</ToneBadge>
  return <ToneBadge tone="good">OK</ToneBadge>
}

function Incidents({ rule: { incidents, metric } }: { rule: AlertRule }) {
  if (!incidents.length)
    return <p className="mt-1 text-xs text-muted-foreground">No alerts in the last 24 hours</p>
  const rest = incidents.length - INCIDENTS_SHOWN
  return (
    <ul className="mt-1 flex flex-wrap gap-x-5 text-xs tabular-nums">
      {incidents.slice(0, INCIDENTS_SHOWN).map((i, index) => (
        // Two addresses can go down in the same minute
        <li key={`${i.start}-${index}`}>
          {i.end ? `${dateTime(i.start)} to ${time(i.end)}` : `Since ${dateTime(i.start)}`}{' '}
          {metric !== 'down' && (
            <span className="text-muted-foreground">highest {formatAlertValue(metric, i.peak)}</span>
          )}
        </li>
      ))}
      {rest > 0 && <li className="text-muted-foreground">and {rest} more</li>}
    </ul>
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
