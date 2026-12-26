import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, useParams } from '@tanstack/react-router'
import type { Deploy, DeployDetail, RouteCompare } from '@vitthas/contracts'
import { BUILD_PREFIX } from '@vitthas/semantics'
import { RouteName, ServiceTag } from '~/components/badges'
import { ChangedFiles } from '~/components/changed-files'
import { LayerLegend } from '~/components/layers'
import { BackLink, List, PageHeader, Section } from '~/components/page'
import { byImpact, describeChange, LayerCompare } from '~/components/route-change'
import { EmptyState } from '~/components/states'
import { QuietIcon } from '~/icons'
import { count, dateTime, minutes, percent, signedMs } from '~/lib/format'
import { sliceOf } from '~/lib/layers'
import { queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'
import { useAdvanced } from '~/lib/view'
import { CompareChart } from './compare-chart'
import { changedRoutes, isInconclusive } from './impact'

export function DeployPage() {
  const { project } = useScope()
  const advanced = useAdvanced()
  const { deployId } = useParams({ from: '/_app/deploys/$deployId' })
  const { data } = useSuspenseQuery(queries.deploy(project, deployId))
  const { deploy: d, routes, newErrors, windowMinutes, afterMinutes } = data
  const retimed = changedRoutes(data).filter((r) => r.verdict !== 'errors')
  return (
    <>
      <PageHeader
        back={<BackLink to="/deploys">Deploys</BackLink>}
        title={headline(data)}
        note={
          <>
            <ServiceTag service={d.service} /> {d.version}
            {d.previousVersion && ` replaced ${d.previousVersion}`} on {dateTime(d.ts)}
            {d.author && ` by ${d.author}`}
          </>
        }
      />
      <Change deploy={d} />
      <Section
        title={advanced ? 'p95 before and after' : 'Response time before and after'}
        note={`${advanced ? '' : 'The slowest 5% of requests took longer than this. '}The open square is the ${minutes(windowMinutes)} before, the filled one the ${minutes(afterMinutes)} after.${advanced ? ' With few requests it looks further, up to 24 hours.' : ''}`}
      >
        {routes.length > 0 ? (
          <CompareChart routes={routes.toSorted(byImpact)} />
        ) : (
          <EmptyState picture={QuietIcon} title="No requests on this version yet">
            The result shows up here when requests come in.
          </EmptyState>
        )}
      </Section>
      {retimed.length > 0 && (
        <Section className="mt-section" title="Where the time went" note="Average time per request">
          <ul className="grid gap-x-10 gap-y-8 lg:grid-cols-2">
            {retimed.map((r) => (
              <LayerChange key={r.routeId} route={r} />
            ))}
          </ul>
          <div className="mt-6">
            <LayerLegend of={retimed.map(({ after }) => after.layers)} />
          </div>
        </Section>
      )}
      {newErrors.length > 0 && (
        <Section className="mt-section" title="Errors that started after this deploy">
          <List>
            {newErrors.map((e) => (
              <li key={e.fingerprint} className="list-row flex items-center gap-4">
                <div className="min-w-0 flex-1">
                  <Link
                    to="/errors/$fingerprint"
                    params={{ fingerprint: e.fingerprint }}
                    className="row-link font-medium break-all"
                  >
                    {e.type}
                  </Link>
                  <p className="text-xs break-words text-muted-foreground">{e.message}</p>
                </div>
                <span className="shrink-0 tabular-nums">{count(e.count, 'time')}</span>
              </li>
            ))}
          </List>
        </Section>
      )}
    </>
  )
}

/** What changed in this deploy. Only known when CI reports it. */
function Change({ deploy: { source, version, message, commit, filesChanged } }: { deploy: Deploy }) {
  return (
    <div className="mb-section max-w-[80ch] border-l-2 pl-4">
      {source === 'detected' ? (
        <p className="text-pretty text-muted-foreground">
          {version.startsWith(BUILD_PREFIX)
            ? 'The app does not say which commit it runs, so this version is an ID made from its files. To see the commit here, set service.version to it with every deploy.'
            : 'Vitthas found this version in your traces. Report deploys from CI to also see the commit and the changed files.'}
        </p>
      ) : (
        <>
          <p className="font-medium break-words">{message}</p>
          <p className="text-xs text-muted-foreground">Commit {commit}</p>
          <ChangedFiles files={filesChanged} />
        </>
      )}
    </div>
  )
}

function headline(detail: DeployDetail) {
  const [first, ...rest] = changedRoutes(detail)
  if (!first) {
    if (detail.newErrors.length > 0) return 'New errors after this deploy'
    if (isInconclusive(detail)) return 'Too few requests after this deploy to compare'
    return 'Nothing got worse after this deploy'
  }
  const { method, path, verdict, before } = first
  const from = verdict === 'errors' ? `, up from ${percent(before.errorRate)}` : ''
  return `${method} ${path} is ${describeChange(first)}${from}${rest.length ? `, and ${count(rest.length, 'more route')} changed` : ''}`
}

function LayerChange({ route: r }: { route: RouteCompare }) {
  const { label } = sliceOf(r.topLayer, useAdvanced())
  return (
    <li>
      <RouteName method={r.method} path={r.path} />
      <p className="mt-1">
        {label} {signedMs(r.topLayerDelta)}
      </p>
      <LayerCompare route={r} className="h-4" />
    </li>
  )
}
