import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { DeployDetail } from '@vitthas/contracts'
import { Ago } from '~/components/ago'
import { List, PageHeader } from '~/components/page'
import { EmptyState, PageSkeleton, Stale } from '~/components/states'
import { DeployIcon } from '~/icons'
import { count, day, minutes, time } from '~/lib/format'
import { queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'
import { changedRoutes, Impact } from './impact'

const isHarmful = (d: DeployDetail) =>
  d.newErrors.length > 0 || changedRoutes(d).some((r) => r.verdict !== 'faster')

export function DeploysPage() {
  const { project, service } = useScope()
  const { data, isPlaceholderData } = useQuery(queries.deploys(project, service))
  if (!data) return <PageSkeleton />
  if (!data.length)
    return (
      <EmptyState picture={DeployIcon} title="No deploys in the last 7 days">
        Vitthas adds a deploy when it sees a new version in your traces, or when your CI reports one.
      </EmptyState>
    )
  const harmful = data.filter(isHarmful).length
  return (
    <Stale active={isPlaceholderData}>
      <PageHeader
        title={
          harmful
            ? `Something got worse after ${harmful} of ${count(data.length, 'deploy')}`
            : 'Nothing got worse after a deploy'
        }
        note={`The last 7 days. Each deploy is compared over the ${minutes(data[0].windowMinutes)} before and after it.`}
      />
      <List>
        {data.map((detail) => (
          <Row key={detail.deploy.id} detail={detail} />
        ))}
      </List>
    </Stale>
  )
}

function Row({ detail }: { detail: DeployDetail }) {
  const { id, ts, service, version, message, author, commit } = detail.deploy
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
        <Link to="/deploys/$deployId" params={{ deployId: id }} className="row-link font-medium break-words">
          {service} {version}
        </Link>
        {message && <p className="mt-0.5 break-words text-muted-foreground">{message}</p>}
        {(author || commit) && (
          <p className="mt-0.5 text-xs text-muted-foreground">
            {[author, commit].filter(Boolean).join(', ')}
          </p>
        )}
      </div>
      <Impact detail={detail} />
    </li>
  )
}
