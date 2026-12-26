import type { ErrorDetail, Occurrences, Process } from '@vitthas/contracts'
import { UNNAMED_ENVIRONMENT } from '@vitthas/semantics'
import type { ReactNode } from 'react'
import { RouteName } from '~/components/badges'
import { Section, TextLink } from '~/components/page'
import { Share } from '~/components/share'
import { int, roughly } from '~/lib/format'

/** What the occurrences have in common, such as one version or one environment. That often points at the cause. */
export function WhereItHappened({ occurrences, process, className }: ErrorDetail & { className?: string }) {
  const { count, environments, versions, routes } = occurrences
  if (count === 0) return null
  const named = environments.some(({ value }) => value !== UNNAMED_ENVIRONMENT)
  const versioned = versions.some(({ value }) => value)
  return (
    <Section className={className} title="Where it happened" note="In the last 24 hours">
      <div className="grid gap-px border bg-border lg:auto-cols-fr lg:grid-flow-col">
        <Shares
          label="Route"
          total={count}
          items={routes.map(({ routeId, method, path, count: times }) => ({
            key: routeId,
            count: times,
            name: routeId ? (
              <TextLink to="/routes/$routeId" params={{ routeId }}>
                <RouteName method={method} path={path} />
              </TextLink>
            ) : (
              'Outside a request'
            ),
          }))}
        />
        {versioned && <Shares label="Version" total={count} items={versions.map(toItem)} />}
        {named && <Shares label="Environment" total={count} items={environments.map(toItem)} />}
      </div>
      <LatestProcess {...process} />
    </Section>
  )
}

/** Errors right after the start often come from the setup, and errors after days from something that runs full */
function LatestProcess({ host, runtime, uptimeMs }: Process) {
  const place = [runtime, host && `on ${host}`].filter(Boolean).join(' ')
  const age = uptimeMs > 0 && `${roughly(uptimeMs)} after the process started`
  if (!place && !age) return null
  return (
    <p className="mt-2 text-xs text-muted-foreground">Latest: {[place, age].filter(Boolean).join(', ')}</p>
  )
}

type Item = { key: string; name: ReactNode; count: number }

const toItem = ({ value, count }: Occurrences['versions'][number]): Item => ({
  key: value,
  name: value || 'No version',
  count,
})

/** The most common values, then all others together */
function Shares({ label, total, items }: { label: string; total: number; items: Item[] }) {
  const others = total - items.reduce((sum, item) => sum + item.count, 0)
  const rows = others > 0 ? [...items, { key: 'others', name: 'Others', count: others }] : items
  return (
    <div className="bg-card p-4">
      <h3 className="mb-2 text-xs text-muted-foreground">{label}</h3>
      <ul className="grid gap-2 text-xs">
        {rows.map(({ key, name, count }) => (
          <li key={key} className="grid grid-cols-[minmax(0,1fr)_auto_minmax(3rem,8rem)] items-center gap-3">
            <span className="truncate font-medium">{name}</span>
            <span className="text-muted-foreground tabular-nums">{count === total ? 'All' : int(count)}</span>
            <Share ratio={count / total} />
          </li>
        ))}
      </ul>
    </div>
  )
}
