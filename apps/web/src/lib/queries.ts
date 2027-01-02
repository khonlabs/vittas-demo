import { type Query, queryOptions, skipToken } from '@tanstack/react-query'
import {
  type AlertCondition,
  type ChatSubject,
  type HealthCheckSettings,
  type LogFilter,
  type Range,
  type RequestFilter,
  RequestFilterSchema,
  type SamplingPolicy,
} from '@vittas/contracts'
import { refreshMs } from '@vittas/core/time-range'
import {
  type IssuesSearch,
  IssuesSearchSchema,
  type LogsSearch,
  LogsSearchSchema,
  type Part,
  type RequestsSearch,
  RequestsSearchSchema,
  type Scope,
} from '~/lib/search'
import { api, type Breakdown, type Exported, type RoutesIn } from './api'
import { HOUR } from './duration'
import { readEvery } from './query-client'

/** Keeps showing the current data when a filter changes, but never data from another project or organization */
const keepWithin = (owner: string) => ({
  placeholderData: <T>(previous: T | undefined, query: Query<T> | undefined) =>
    query?.queryKey[1] === owner ? previous : undefined,
})

/** Keeps only the filters of what a page has in its URL, so the same filter always gives the same key */
const filterOf = (search: RequestFilter) => RequestFilterSchema.parse(search)

/** Data of a live range is read again while its page is open. A fixed range always shows the same period. */
const keepUp = (range: Range) => ({ refetchInterval: readEvery(() => refreshMs(range)) })

/**
 * For a list with one of its rows open in the panel. The rows stay where they are, also after a visit to the full page,
 * until the panel closes. Changes that people make themselves still show.
 */
export const heldWhile = (open: string | boolean | undefined) =>
  open ? { refetchInterval: readEvery(() => false), staleTime: Number.POSITIVE_INFINITY, gcTime: HOUR } : {}

/** Same interval as the worker evaluates rules */
const ALERTS_REFRESH_MS = 30_000

const UPTIME_REFRESH_MS = 30_000
/** People wait for it to say that an outage is over */
const SITUATION_REFRESH_MS = 20_000
/** People wait for the first answer of a new address, and for the second one after a failed check */
const UPTIME_SOON_MS = 2_000

/** Same interval as the worker looks for errors, issues and deploys, and checks the monthly limit. Storage grows just as slowly. */
const WORKER_REFRESH_MS = 60_000

/** AI takes from a few seconds to several minutes, and people wait for it */
const AI_POLL_MS = 1_000

/** Keys are [type, project or organization, ...], so a whole group or a single project can be invalidated */
export const queries = {
  /** Changes only on sign in or sign out, which reload the whole page anyway */
  session: () =>
    queryOptions({ queryKey: ['session'], queryFn: api.session, staleTime: Number.POSITIVE_INFINITY }),
  invitation: (token: string) =>
    queryOptions({ queryKey: ['invitation', token], queryFn: () => api.invitation(token) }),
  passwordReset: (token: string) =>
    queryOptions({ queryKey: ['password-reset', token], queryFn: () => api.passwordReset(token) }),

  organizations: () => queryOptions({ queryKey: ['organizations'], queryFn: api.organizations }),
  members: (organization: string) =>
    queryOptions({ queryKey: ['members', organization], queryFn: () => api.members(organization) }),
  invitations: (organization: string) =>
    queryOptions({ queryKey: ['invitations', organization], queryFn: () => api.invitations(organization) }),
  projectSummaries: (organization: string, range: Range) =>
    queryOptions({
      queryKey: ['project-summaries', organization, range],
      queryFn: () => api.projectSummaries(organization, range),
      ...keepUp(range),
      ...keepWithin(organization),
    }),

  /** With their services, and a new one of those can come at any time */
  projects: () =>
    queryOptions({
      queryKey: ['projects'],
      queryFn: api.projects,
      refetchInterval: readEvery(() => WORKER_REFRESH_MS),
    }),
  activity: (project: string) =>
    queryOptions({ queryKey: ['activity', project], queryFn: () => api.activity(project) }),
  connection: (project: string) =>
    queryOptions({ queryKey: ['connection', project], queryFn: () => api.connection(project) }),

  overview: (scope: Scope) =>
    queryOptions({
      queryKey: ['overview', scope.project, scope],
      queryFn: () => api.overview(scope),
      ...keepUp(scope.range),
      ...keepWithin(scope.project),
    }),
  /** The same for every service of the scope */
  serviceMap: (scope: Scope) =>
    queryOptions({
      queryKey: ['service-map', scope.project, scope.range, scope.environment],
      queryFn: () => api.serviceMap(scope),
      ...keepUp(scope.range),
      ...keepWithin(scope.project),
    }),
  /** About now, also while the page shows a period in the past */
  situation: ({ project, environment, service }: Part) =>
    queryOptions({
      queryKey: ['situation', project, environment, service],
      queryFn: () => api.situation({ project, environment, service }),
      refetchInterval: readEvery(() => SITUATION_REFRESH_MS),
      ...keepWithin(project),
    }),
  timeline: (scope: Scope, filter: RequestFilter = {}) =>
    queryOptions({
      queryKey: ['timeline', scope.project, scope, filterOf(filter)],
      queryFn: () => api.timeline(scope, filterOf(filter)),
      ...keepUp(scope.range),
      ...keepWithin(scope.project),
    }),
  points: (scope: Scope, filter: RequestFilter = {}) =>
    queryOptions({
      queryKey: ['points', scope.project, scope, filterOf(filter)],
      queryFn: () => api.points(scope, filterOf(filter)),
      ...keepUp(scope.range),
      ...keepWithin(scope.project),
    }),
  traffic: (scope: Scope, filter: RequestFilter = {}) =>
    queryOptions({
      queryKey: ['traffic', scope.project, scope, filterOf(filter)],
      queryFn: () => api.traffic(scope, filterOf(filter)),
      ...keepUp(scope.range),
      ...keepWithin(scope.project),
    }),
  timeSpent: (scope: Scope, filter: RequestFilter = {}) =>
    queryOptions({
      queryKey: ['time-spent', scope.project, scope, filterOf(filter)],
      queryFn: () => api.timeSpent(scope, filterOf(filter)),
      ...keepUp(scope.range),
      ...keepWithin(scope.project),
    }),
  routes: (scope: Scope, { filter, ...list }: RoutesIn) => {
    const routes = { ...list, filter: filterOf(filter) }
    return queryOptions({
      queryKey: ['routes', scope.project, scope, routes],
      queryFn: () => api.routes(scope, routes),
      ...keepUp(scope.range),
      ...keepWithin(scope.project),
    })
  },
  /** The busiest ones with these words in them. Suggestions that stay until the next ones are there. */
  routeNames: (project: string, q: string) =>
    queryOptions({
      queryKey: ['route-names', project, q],
      queryFn: () => api.routeNames(project, q),
      ...keepWithin(project),
    }),
  /** What a route is called never changes */
  routeName: (project: string, route: string) =>
    queryOptions({
      queryKey: ['route-name', project, route],
      queryFn: () => api.routeName(project, route),
      staleTime: Number.POSITIVE_INFINITY,
    }),
  /** The same for every service of the scope, because a route belongs to one */
  route: (scope: Scope, id: string) =>
    queryOptions({
      queryKey: ['route', scope.project, id, scope.range, scope.environment],
      queryFn: () => api.route(scope, id),
      ...keepUp(scope.range),
      ...keepWithin(scope.project),
    }),
  breakdown: (scope: Scope, { by, measure, filter }: Breakdown) => {
    const breakdown = { by, measure, filter: filterOf(filter) }
    return queryOptions({
      queryKey: ['breakdown', scope.project, scope, breakdown],
      queryFn: () => api.breakdown(scope, breakdown),
      ...keepUp(scope.range),
      ...keepWithin(scope.project),
    })
  },
  requests: (scope: Scope, params: RequestsSearch) => {
    // The route's search includes shared filters. Keep only this page's own, so the key is the same everywhere.
    const search = RequestsSearchSchema.parse(params)
    return queryOptions({
      queryKey: ['requests', scope.project, scope, search],
      queryFn: () => api.requests(scope, search),
      ...keepUp(scope.range),
      ...keepWithin(scope.project),
    })
  },
  trace: (project: string, id: string) =>
    queryOptions({ queryKey: ['trace', project, id], queryFn: () => api.trace(project, id) }),
  traceLogs: (project: string, id: string) =>
    queryOptions({
      queryKey: ['trace-logs', project, id],
      queryFn: () => api.traceLogs(project, id),
      throwOnError: false,
    }),
  traceMetrics: (project: string, id: string) =>
    queryOptions({
      queryKey: ['trace-metrics', project, id],
      queryFn: () => api.traceMetrics(project, id),
      throwOnError: false,
    }),

  logs: (scope: Scope, params: LogsSearch) => {
    const search = LogsSearchSchema.parse(params)
    return queryOptions({
      queryKey: ['logs', scope.project, scope, search],
      queryFn: () => api.logs(scope, search),
      ...keepUp(scope.range),
      ...keepWithin(scope.project),
    })
  },
  logVolume: (scope: Scope, { q, level }: LogFilter) =>
    queryOptions({
      queryKey: ['log-volume', scope.project, scope, { q, level }],
      queryFn: () => api.logVolume(scope, { q, level }),
      ...keepUp(scope.range),
      ...keepWithin(scope.project),
    }),
  metrics: (scope: Scope) =>
    queryOptions({
      queryKey: ['metrics', scope.project, 'list', scope],
      queryFn: () => api.metrics(scope),
      ...keepUp(scope.range),
      ...keepWithin(scope.project),
    }),
  metric: (scope: Scope, name: string, by?: string) =>
    queryOptions({
      queryKey: ['metrics', scope.project, 'detail', name, scope, by],
      queryFn: () => api.metric(scope, name, by),
      ...keepUp(scope.range),
      ...keepWithin(scope.project),
    }),

  errors: ({ project, environment, service }: Part) =>
    queryOptions({
      queryKey: ['errors', project, 'list', environment, service],
      queryFn: () => api.errors({ project, environment, service }),
      refetchInterval: readEvery(() => WORKER_REFRESH_MS),
      ...keepWithin(project),
    }),
  error: (project: string, fingerprint: string) =>
    queryOptions({
      queryKey: ['errors', project, 'detail', fingerprint],
      queryFn: () => api.error(project, fingerprint),
      refetchInterval: readEvery(() => WORKER_REFRESH_MS),
    }),

  /** Without a filter, the open ones that come first and how many there are. */
  issues: ({ project, environment, service }: Part, search: IssuesSearch = {}) => {
    const filter = IssuesSearchSchema.parse(search)
    return queryOptions({
      queryKey: ['issues', project, 'list', environment, service, filter],
      queryFn: () => api.issues({ project, environment, service }, filter),
      refetchInterval: readEvery(() => WORKER_REFRESH_MS),
      ...keepWithin(project),
    })
  },
  issue: (project: string, id: string) =>
    queryOptions({
      queryKey: ['issues', project, 'detail', id],
      queryFn: () => api.issue(project, id),
      refetchInterval: readEvery(() => WORKER_REFRESH_MS),
    }),
  explanation: (project: string, issue: string) =>
    queryOptions({
      queryKey: ['explanation', project, issue],
      queryFn: () => api.explanation(project, issue),
      refetchInterval: readEvery((data) => data?.attempt?.status === 'pending' && AI_POLL_MS),
      throwOnError: false,
    }),
  /** What people asked the AI about an issue or a request */
  chat: (project: string, { kind, id }: ChatSubject) =>
    queryOptions({
      queryKey: ['chat', project, kind, id],
      queryFn: () => api.chat(project, { kind, id }),
      refetchInterval: readEvery(
        (data) => !!data?.questions.some(({ status }) => status === 'pending') && AI_POLL_MS,
      ),
      throwOnError: false,
    }),

  /** Only for admins */
  shares: (project: string) =>
    queryOptions({ queryKey: ['shares', project], queryFn: () => api.shares(project) }),
  sharedPage: (token: string) =>
    queryOptions({ queryKey: ['shared-page', token], queryFn: () => api.sharedPage(token) }),

  deploys: ({ project, environment, service }: Part) =>
    queryOptions({
      queryKey: ['deploys', project, 'list', environment, service],
      queryFn: () => api.deploys({ project, environment, service }),
      refetchInterval: readEvery(() => WORKER_REFRESH_MS),
      ...keepWithin(project),
    }),
  /** Reads what each deploy changed from telemetry, so only the page that shows it asks for it */
  comparedDeploys: ({ project, environment, service }: Part) =>
    queryOptions({
      queryKey: ['deploys', project, 'compared', environment, service],
      queryFn: () => api.comparedDeploys({ project, environment, service }),
      refetchInterval: readEvery(() => WORKER_REFRESH_MS),
      ...keepWithin(project),
    }),
  deploy: (project: string, id: string) =>
    queryOptions({
      queryKey: ['deploys', project, 'detail', id],
      queryFn: () => api.deploy(project, id),
      refetchInterval: readEvery(() => WORKER_REFRESH_MS),
    }),

  uptime: (project: string) =>
    queryOptions({
      queryKey: ['uptime', project],
      queryFn: () => api.uptime(project),
      refetchInterval: ({ state }) =>
        state.data?.some(({ status }) => status === 'waiting' || status === 'failing')
          ? UPTIME_SOON_MS
          : UPTIME_REFRESH_MS,
    }),

  alerts: (project: string) =>
    queryOptions({
      queryKey: ['alerts', project, 'list'],
      queryFn: () => api.alerts(project),
      refetchInterval: readEvery(() => ALERTS_REFRESH_MS),
    }),
  firingAlerts: (project: string) =>
    queryOptions({
      queryKey: ['alerts', project, 'firing'],
      queryFn: () => api.firingAlerts(project),
      refetchInterval: readEvery(() => ALERTS_REFRESH_MS),
    }),
  /** No condition while the form is still incomplete */
  alertPreview: (project: string, condition: AlertCondition | undefined) =>
    queryOptions({
      queryKey: ['alert-preview', project, condition],
      queryFn: condition ? () => api.previewAlert(project, condition) : skipToken,
      ...keepWithin(project),
    }),
  healthCheckSettings: (project: string) =>
    queryOptions({
      queryKey: ['health-check-settings', project],
      queryFn: () => api.healthCheckSettings(project),
    }),
  /** Without settings, such as while a path is half typed, the last answer stays */
  healthCheckPreview: (project: string, settings: HealthCheckSettings | undefined) =>
    queryOptions({
      queryKey: ['health-check-preview', project, settings],
      queryFn: settings ? () => api.previewHealthChecks(project, settings) : skipToken,
      ...keepWithin(project),
    }),
  samplingPolicy: (project: string) =>
    queryOptions({ queryKey: ['sampling-policy', project], queryFn: () => api.samplingPolicy(project) }),
  samplingPreview: (project: string, policy: SamplingPolicy) =>
    queryOptions({
      queryKey: ['sampling-preview', project, policy],
      queryFn: () => api.previewSampling(project, policy),
      ...keepWithin(project),
    }),

  assistants: () => queryOptions({ queryKey: ['assistants'], queryFn: api.assistants }),
  assistantRequest: (request: string) =>
    queryOptions({
      queryKey: ['assistant-request', request],
      queryFn: () => api.assistantRequest(request),
    }),

  emailSettings: () => queryOptions({ queryKey: ['email-settings'], queryFn: api.emailSettings }),
  exportContents: (of: Exported) =>
    queryOptions({ queryKey: ['export-contents', of], queryFn: () => api.exportContents(of) }),
  exportStatus: (id: string) =>
    queryOptions({
      queryKey: ['export-status', id],
      queryFn: () => api.exportStatus(id),
      refetchInterval: ({ state: { data } }) =>
        data?.state === 'done' || data?.state === 'failed' ? false : 1000,
    }),
  /** Whether the worker is behind, and with what. Until it works again, no page can say that everything is fine. */
  status: () =>
    queryOptions({
      queryKey: ['status'],
      queryFn: api.status,
      refetchInterval: readEvery(() => WORKER_REFRESH_MS),
    }),
  storage: () =>
    queryOptions({
      queryKey: ['storage'],
      queryFn: api.storage,
      refetchInterval: readEvery(() => WORKER_REFRESH_MS),
    }),
  aiSetting: (organization: string) =>
    queryOptions({ queryKey: ['ai-setting', organization], queryFn: () => api.aiSetting(organization) }),

  /** Only for admins */
  destinations: (organization: string) =>
    queryOptions({
      queryKey: ['destinations', organization],
      queryFn: () => api.destinations(organization),
    }),

  usage: (organization: string, month: string | undefined) =>
    queryOptions({
      queryKey: ['usage', organization, 'month', month],
      queryFn: () => api.usage(organization, month),
      refetchInterval: readEvery(() => WORKER_REFRESH_MS),
      ...keepWithin(organization),
    }),
  projectUsage: (project: string, month: string | undefined) =>
    queryOptions({
      queryKey: ['project-usage', project, month],
      queryFn: () => api.projectUsage(project, month),
      refetchInterval: readEvery(() => WORKER_REFRESH_MS),
      ...keepWithin(project),
    }),
  /** Only for admins */
  usageLimit: (organization: string) =>
    queryOptions({
      queryKey: ['usage', organization, 'limit'],
      queryFn: () => api.usageLimit(organization),
      refetchInterval: readEvery(() => WORKER_REFRESH_MS),
    }),
}
