import { Link } from '@tanstack/react-router'
import type { Deploy, DeployDetail, RouteCompare } from '@vittas/contracts'
import { BUILD_PREFIX } from '@vittas/semantics'
import { RouteName, ServiceTag } from '~/components/badges'
import { ChangedFiles } from '~/components/changed-files'
import { LayerLegend } from '~/components/layers'
import { OnEnvironment } from '~/components/on-environment'
import { BackLink, List, PageHeader, Section, TextLink } from '~/components/page'
import { LayerCompare } from '~/components/route-change'
import { EmptyState } from '~/components/states'
import { QuietIcon } from '~/icons'
import { count, dateTime, minutes, percent, signedMs } from '~/lib/format'
import { sliceOf } from '~/lib/layers'
import { byImpact, describeChange } from '~/lib/route-change'
import { useAdvanced } from '~/lib/view'
import { CompareChart } from './compare-chart'
import { changedRoutes, isInconclusive } from './impact'

/** What one deploy changed, on its page and in a panel. */
export function DeployDetails({ detail }: { detail: DeployDetail }) {
  const advanced = useAdvanced()
  const { deploy: d, routes, hidden, newErrors, windowMinutes, afterMinutes } = detail
  const retimed = changedRoutes(detail).filter((r) => r.verdict !== 'errors')
  return (
    <div className="@container">
      <PageHeader
        back={<BackLink to="/deploys">Deploys</BackLink>}
        title={headline(detail)}
        note={
          <>
            <ServiceTag service={d.service} /> {d.version}
            <OnEnvironment name={d.environment} />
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
          <>
            <CompareChart routes={routes.toSorted(byImpact)} environment={d.environment} />
            {hidden > 0 && (
              <p className="mt-3 text-xs text-muted-foreground">
                {count(hidden, 'more route')} changed less or had fewer requests.
              </p>
            )}
          </>
        ) : (
          <EmptyState picture={QuietIcon} title="No requests on this version yet">
            The result shows up here when requests come in.
          </EmptyState>
        )}
      </Section>
      {retimed.length > 0 && (
        <Section className="mt-section" title="Where the time went" note="In a typical request">
          <ul className="grid gap-x-10 gap-y-8 @4xl:grid-cols-2">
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
        <Section
          className="mt-section"
          title="Errors that started with this deploy"
          note="How often they happened in the last 24 hours"
        >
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
                  <p className="text-xs text-muted-foreground">{e.message}</p>
                </div>
                <span className="shrink-0 tabular-nums">{count(e.count, 'time')}</span>
              </li>
            ))}
          </List>
        </Section>
      )}
    </div>
  )
}

/** What changed in this deploy. Only known when CI reports it. */
function Change({ deploy: { source, version, message, commit, filesChanged } }: { deploy: Deploy }) {
  const isKnown = message || commit || filesChanged.length > 0
  return (
    <div className="mb-section max-w-[80ch] border-l-2 pl-4">
      {isKnown ? (
        <>
          {message && <p className="font-medium">{message}</p>}
          {commit && <p className="text-xs text-muted-foreground">Commit {commit}</p>}
          <ChangedFiles files={filesChanged} />
        </>
      ) : (
        <p className="text-pretty text-muted-foreground">
          {source === 'reported'
            ? 'Your CI reported this deploy without its commit.'
            : version.startsWith(BUILD_PREFIX)
              ? 'The app does not say which commit it runs, so this version is an ID made from its files.'
              : 'Vittas found this version in your traces.'}{' '}
          <TextLink to="/settings/connect" hash="report-deploys">
            Report the commit from CI
          </TextLink>{' '}
          to see it here with the changed files.
        </p>
      )}
    </div>
  )
}

function headline(detail: DeployDetail) {
  const [first, ...rest] = changedRoutes(detail)
  if (!first) {
    if (detail.newErrors.length > 0) return 'New errors after this deploy'
    if (isInconclusive(detail)) return 'Not enough requests after this deploy to compare yet'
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
