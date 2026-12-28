import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { DeployDetail } from '@vittas/contracts'
import { cn } from 'cn'
import { Ago } from '~/components/ago'
import { DeployedTo } from '~/components/deployed-to'
import { List, PageHeader, TextLink } from '~/components/page'
import { usePanel, useRowLink } from '~/components/side-panel'
import { EmptyState, PageSkeleton, Stale } from '~/components/states'
import { DeployIcon } from '~/icons'
import { count, day, minutes, time } from '~/lib/format'
import { heldWhile, queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'
import { DeploysInPanel } from './deploys-in-panel'
import { changedRoutes, Impact } from './impact'

const isHarmful = (d: DeployDetail) =>
  d.newErrors.length > 0 || changedRoutes(d).some((r) => r.verdict !== 'faster')

export function DeploysPage() {
  const { project, service } = useScope()
  const { open } = usePanel()
  const { data, isPlaceholderData } = useQuery({
    ...queries.comparedDeploys(project, service),
    ...heldWhile(open),
  })
  if (!data) return <PageSkeleton />
  const { deploys, total, days } = data
  const [latest] = deploys
  if (!latest)
    return (
      <EmptyState
        picture={DeployIcon}
        title={`No deploys in the last ${days} days`}
        action={
          <TextLink to="/settings/connect" hash="report-deploys">
            Report deploys from CI
          </TextLink>
        }
      >
        Vittas adds a deploy when another version starts to answer requests, or when your CI reports one.
      </EmptyState>
    )
  const harmful = deploys.filter(isHarmful).length
  const shown = total > deploys.length ? `The latest ${deploys.length} of ${total} deploys in` : 'Deploys of'
  return (
    <Stale active={isPlaceholderData}>
      <PageHeader
        title={
          harmful
            ? `Something got worse after ${harmful} of ${count(deploys.length, 'deploy')}`
            : 'Nothing got worse after a deploy'
        }
        note={`${shown} the last ${days} days. Each one is compared over the ${minutes(latest.windowMinutes)} before and after it.`}
      />
      <DeploysInPanel>
        <List className={cn(open && 'beside-panel')}>
          {deploys.map((detail) => (
            <Row key={detail.deploy.id} detail={detail} />
          ))}
        </List>
      </DeploysInPanel>
    </Stale>
  )
}

/** On a wide screen every line stays one line, so no row moves when a panel makes the list narrower. */
function Row({ detail }: { detail: DeployDetail }) {
  const { id, ts, service, version, message, author, commit } = detail.deploy
  const rowLink = useRowLink()
  return (
    <li className="list-row grid gap-x-6 gap-y-3 py-4 md:grid-cols-[7rem_minmax(0,1fr)_minmax(0,1fr)]">
      <p className="text-xs text-muted-foreground tabular-nums">
        <Ago ts={ts} />
        <span className="md:hidden">, </span>
        <span className="md:block">
          {day(ts)} {time(ts)}
        </span>
      </p>
      <div className="min-w-0">
        <Link
          to="/deploys/$deployId"
          params={{ deployId: id }}
          className="row-link font-medium break-words xl:block xl:truncate"
          {...rowLink(id)}
        >
          {service} {version}
          <DeployedTo deploy={detail.deploy} />
        </Link>
        {message && <p className="mt-0.5 break-words text-muted-foreground xl:truncate">{message}</p>}
        {(author || commit) && (
          <p className="mt-0.5 text-xs text-muted-foreground xl:truncate">
            {[author, commit].filter(Boolean).join(', ')}
          </p>
        )}
      </div>
      <Impact detail={detail} />
    </li>
  )
}
