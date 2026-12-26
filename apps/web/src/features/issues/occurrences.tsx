import type { ErrorDetail, Occurrences, Process } from '@vitthas/contracts'
import { UNNAMED_ENVIRONMENT } from '@vitthas/semantics'
import type { ReactNode } from 'react'
import { RouteName } from '~/components/badges'
import { TextLink } from '~/components/page'
import { int, roughly } from '~/lib/format'
import { Fact } from './story'

/** What the occurrences have in common, such as one version or one environment. That often points at the cause. */
export function WhereItHappened({ occurrences, process }: Pick<ErrorDetail, 'occurrences' | 'process'>) {
  const { count, environments, versions, routes } = occurrences
  const named = environments.some(({ value }) => value !== UNNAMED_ENVIRONMENT)
  const versioned = versions.some(({ value }) => value)
  return (
    <>
      {count > 0 && (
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
      )}
      {versioned && <Shares label="Version" total={count} items={versions.map(toItem)} />}
      {named && <Shares label="Environment" total={count} items={environments.map(toItem)} />}
      <LatestProcess {...process} />
    </>
  )
}

/** Errors right after the start often come from the setup, and errors after days from something that runs full */
function LatestProcess({ host, runtime, uptimeMs }: Process) {
  const place = [runtime, host && `on ${host}`].filter(Boolean).join(' ')
  const age = uptimeMs > 0 && `${roughly(uptimeMs)} after the process started`
  if (!place && !age) return null
  return <Fact label="Latest one ran on">{[place, age].filter(Boolean).join(', ')}</Fact>
}

type Item = { key: string; name: ReactNode; count: number }

const toItem = ({ value, count }: Occurrences['versions'][number]): Item => ({
  key: value,
  name: value || 'No version',
  count,
})

/** The most common values, then all others together. A single value needs no bar. */
function Shares({ label, total, items }: { label: string; total: number; items: Item[] }) {
  const others = total - items.reduce((sum, item) => sum + item.count, 0)
  const rows = others > 0 ? [...items, { key: 'others', name: 'Others', count: others }] : items
  return (
    <Fact label={label}>
      <ul className="space-y-1.5">
        {rows.map(({ key, name, count }) => (
          <li key={key}>
            <span className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate">{name}</span>
              {rows.length > 1 && <span className="text-xs text-muted-foreground">{int(count)}</span>}
            </span>
            {rows.length > 1 && (
              <span aria-hidden className="mt-1 block h-1 bg-accent">
                <span className="block h-full bg-primary" style={{ width: `${(count / total) * 100}%` }} />
              </span>
            )}
          </li>
        ))}
      </ul>
    </Fact>
  )
}
