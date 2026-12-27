import type { UptimeCheck, UptimeSlot } from '@vitthas/contracts'
import { UPTIME_DAYS, uptimeName, uptimeReason } from '@vitthas/core/uptime'
import { cn } from 'cn'
import { Ago } from '~/components/ago'
import { ToneBadge } from '~/components/badges'
import { SparkLine } from '~/components/charts/spark'
import { ConfirmButton } from '~/components/confirm-button'
import { DeleteIcon } from '~/icons'
import { count, dateTime, minutes, ms, span } from '~/lib/format'
import { useCanEdit } from '~/lib/scope'
import { useDeleteCheck } from './use-uptime-mutations'

const SLOT_MS = 30 * 60_000

/** Rounded down, because 100% has to mean that no check failed. */
const uptimePercent = (share: number) => `${Math.floor(share * 10_000) / 100}%`

/** One address: how it is now, and how its last 24 hours were. */
export function CheckRow({ check }: { check: UptimeCheck }) {
  const { url, intervalMinutes, uptime, slots } = check
  const canEdit = useCanEdit()
  const name = uptimeName(url)
  return (
    <li className="list-row flex flex-wrap items-center gap-x-6 gap-y-3">
      <div className="flex min-w-0 flex-1 items-start gap-4">
        <div className="w-20 shrink-0">
          <Status check={check} />
        </div>
        <div className="min-w-0">
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            title={url}
            className="block truncate font-medium hover:underline"
          >
            {name}
          </a>
          <p className="text-xs">
            <Latest check={check} />
          </p>
          <p className="text-xs text-muted-foreground">
            Checked every {minutes(intervalMinutes).replace(/^1 /, '')}
          </p>
        </div>
      </div>
      <div className="max-lg:hidden">
        <SparkLine
          values={slots.map((slot) => slot.durationMs)}
          label={`Response time of ${name} over the last 24 hours`}
          color="var(--time)"
        />
      </div>
      <div className="flex items-center gap-6 max-md:order-last max-md:w-full">
        <Strip slots={slots} name={name} />
        <div className="w-18 shrink-0 text-right tabular-nums">
          <p className="font-medium">{uptime === null ? 'No data' : uptimePercent(uptime)}</p>
          <p className="text-xs text-muted-foreground">{UPTIME_DAYS} days</p>
        </div>
      </div>
      {canEdit && <DeleteCheck check={check} name={name} />}
    </li>
  )
}

function Status({ check: { latest, downSince } }: { check: UptimeCheck }) {
  if (!latest) return <ToneBadge tone="neutral">Waiting</ToneBadge>
  return downSince === null ? (
    <ToneBadge tone="good">Up</ToneBadge>
  ) : (
    <ToneBadge tone="critical">Down</ToneBadge>
  )
}

function Latest({ check: { latest, downSince } }: { check: UptimeCheck }) {
  if (!latest) return 'The first check runs in a few seconds'
  if (downSince !== null) return `${uptimeReason(latest)}, since ${dateTime(downSince)}`
  return (
    <>
      Answered in {ms(latest.durationMs ?? 0)}, <Ago ts={latest.checkedAt} />
    </>
  )
}

function describeSlot({ ts, checks, failed }: UptimeSlot) {
  const period = span(ts, ts + SLOT_MS)
  if (checks === 0) return `${period}: not checked`
  return failed === 0 ? `${period}: up` : `${period}: ${failed} of ${count(checks, 'check')} failed`
}

/** A bar for every half hour. The ones with a failure are red and also taller, so nobody has to tell them apart by color. */
function Strip({ slots, name }: { slots: UptimeSlot[]; name: string }) {
  const bad = slots.filter((slot) => slot.failed > 0).length
  return (
    <div
      role="img"
      aria-label={`${name} over the last 24 hours: ${bad ? `checks failed in ${bad} of ${slots.length} half hours` : 'no failed check'}`}
      className="flex h-7 w-60 items-end gap-px max-md:w-auto max-md:flex-1"
    >
      {slots.map((slot) => (
        <span key={slot.ts} title={describeSlot(slot)} className="flex h-full flex-1 items-end">
          <span
            className={cn(
              'w-full',
              slot.checks === 0
                ? 'h-px bg-(--axis)'
                : slot.failed > 0
                  ? 'h-full bg-critical'
                  : 'h-1/2 bg-good-ink',
            )}
          />
        </span>
      ))}
    </div>
  )
}

function DeleteCheck({ check, name }: { check: UptimeCheck; name: string }) {
  const remove = useDeleteCheck()
  return (
    <ConfirmButton
      variant="ghost"
      size="icon-lg"
      aria-label={`Stop checking ${name}`}
      title={`Stop checking ${name}?`}
      description="What Vitthas knows about its uptime is deleted as well."
      action="Stop checking"
      onConfirm={() => remove.mutate(check)}
    >
      <DeleteIcon />
    </ConfirmButton>
  )
}
