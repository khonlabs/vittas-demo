import type { McpServer, ToolCallback } from '@modelcontextprotocol/server'
import { isTooSlow } from '@vittas/clickhouse'
import {
  type Deploy,
  type ExplanationEvidence,
  type Issue,
  type IssueExplanation,
  type IssueKind,
  IssueKindSchema,
  IssueViewSchema,
  LogFilterSchema,
  type Page,
  PageAddressSchema,
  RequestStatusSchema,
  RouteGroupSchema,
} from '@vittas/contracts'
import { pageLink, routeLabel, situationOf, windowOf } from '@vittas/core'
import { z } from 'zod'
import type { Context } from '../context'
import { TooMuchToReadError } from '../errors'
import { projectFor } from '../queries/access'
import { routeLabelsOf } from '../queries/catalog'
import { comparedDeploysOf, deployDetailOf } from '../queries/deploys'
import { errorDetailOf } from '../queries/errors'
import { explanationOf } from '../queries/explanations'
import { issueDetailOf, listIssues } from '../queries/issues'
import { logPageOf, selectLogs, traceLogsOf, withErrors } from '../queries/logs'
import { listMetrics, metricOf } from '../queries/metrics'
import { lastDayOf } from '../queries/occurrences'
import { listOrganizations } from '../queries/organizations'
import { overviewOf } from '../queries/overview'
import { listProjects } from '../queries/projects'
import { pageOf, selectRequests } from '../queries/requests'
import { listRoutes, routeDetailOf } from '../queries/routes'
import { signsOf } from '../queries/situation'
import { traceOf } from '../queries/trace'
import { traceMetricsOf } from '../queries/trace-metrics'
import { alertsOf, shortSituationOf, uptimeOf } from './alerts-and-uptime'
import { toText } from './answer'
import { linesOf, shortLogOf } from './log-lines'
import { withOpenIds } from './open-ids'
import { outlineOf } from './outline'
import { PeriodSchema } from './period'

/** More rows than this fill the memory of an assistant without helping it choose. */
const LISTED = 50

/** Something the assistant can correct, so its message says what to do next. */
class ToolError extends Error {}

/** What an assistant can do something about. Undefined for anything else. */
function whatWentWrong(error: unknown) {
  if (error instanceof ToolError) return error.message
  if (isTooSlow(error)) return new TooMuchToReadError().detail
}

const missing = (what: string, tool: string) =>
  new ToolError(`There is no such ${what}. It may have expired. Use ${tool} to find one.`)

const project = z.string().describe('The `project` value from list_projects')
const environment = z
  .string()
  .optional()
  .describe('Only this environment, such as production. Leave it out for all of them together.')
const service = z.string().optional().describe('Only this service. Leave it out for all services.')
const range = PeriodSchema.default('24h')
const limit = z.number().int().min(1).max(LISTED).default(LISTED).describe('How many a page has')
const method = z
  .string()
  .optional()
  .describe(
    'Such as `GET`. `JOB` is for background jobs, which are only listed without it when a service ran nothing else',
  )
/** For lists that go on while an assistant reads them */
const paging = {
  limit,
  page: PageAddressSchema.optional().describe(
    'The `next` of the answer before, to go on where it ended. Nothing comes twice, whatever arrived meanwhile. Leave it out for the first page. An answer without a `next` is the last one.',
  ),
}

/** What a deploy is called. The rest comes with get_deploy. */
const nameOf = ({ id, version, ts }: Deploy) => ({ id, version, ts })

/** An assistant only goes on. What it has read stays in its context. */
const toAnswer = <Item>({ total, next, items }: Page<Item>) => ({ total, next, items })

/** Enough to choose an issue. Its evidence comes with get_issue. */
const summaryOf = ({ evidence, fingerprint, suspectDeploy, ...issue }: Issue) => ({
  ...issue,
  suspectDeploy: suspectDeploy && nameOf(suspectDeploy),
})

/** Without what the issue around it already says: which error it is, and everything about the suspected deploy */
function toEvidence(kind: IssueKind, item: ExplanationEvidence) {
  if (item.type === 'deployment') return { ...item, deploy: nameOf(item.deploy) }
  if (item.type !== 'exception' || kind !== 'error') return item
  const { fingerprint, ...rest } = item
  return rest
}

/** The statements with the evidence that they cite, which the issue itself may no longer have */
function toExplanation(kind: IssueKind, { outdated, content, evidence }: IssueExplanation) {
  const { summary, claims, nextSteps } = content
  const cited = new Set([summary, ...claims, ...nextSteps].flatMap((statement) => statement.evidence))
  return {
    outdated,
    ...content,
    citedEvidence: evidence.filter(({ id }) => cited.has(id)).map((item) => toEvidence(kind, item)),
  }
}

type Project = NonNullable<Awaited<ReturnType<typeof projectFor>>>['project']

type ToolContext = Pick<Context, 'clickhouse' | 'postgres' | 'settings' | 'log' | 'selfCheck' | 'mcpUrl'>

/** Who an assistant reads for, and the organizations this user chose for it */
export type Reader = { userId: string; organizations: string[] }

/**
 * What an AI assistant can do for one user. Every tool only reads, and finds projects through the memberships of the user,
 * the same way as the web app does, but only in the organizations that the user chose.
 */
export function registerTools(server: McpServer, context: ToolContext, { userId, organizations }: Reader) {
  const { clickhouse, postgres, log, mcpUrl } = context

  type Description<Input> = { title: string; description: string; input: Input }

  const add = <Input extends z.ZodObject>(
    name: string,
    { title, description, input }: Description<Input>,
    run: (input: z.output<Input>) => Promise<object>,
  ) => {
    const answer = async (args: z.output<Input>) => {
      try {
        return { content: [{ type: 'text', text: toText(await run(args)) }] }
      } catch (error) {
        const expected = whatWentWrong(error)
        if (!expected) log.error('An MCP tool failed', { tool: name, error })
        const text = expected ?? 'Something went wrong in Vittas. Try again later.'
        return { content: [{ type: 'text', text }], isError: true }
      }
    }
    server.registerTool(
      name,
      { title, description, inputSchema: input, annotations: { readOnlyHint: true, openWorldHint: false } },
      // The SDK picks the shape of a callback from its input, which TypeScript can't follow inside a generic function
      answer as ToolCallback<Input>,
    )
  }

  const canRead = ({ organizationId }: { organizationId: string }) => organizations.includes(organizationId)

  async function open(slug: string) {
    const found = await projectFor(postgres, userId, slug)
    if (!found || !canRead(found.project)) throw missing('project', 'list_projects')
    return found.project
  }

  const linkTo = (path: string, { slug }: Project, search: Record<string, string> = {}) =>
    pageLink(mcpUrl!, path, { project: slug, ...search })

  /** A tool about one project, whose answer only has ids that other tools open */
  const addForProject = <Input extends z.ZodObject<{ project: z.ZodString }>>(
    name: string,
    description: Description<Input>,
    run: (project: Project, input: z.output<Input>) => Promise<object>,
  ) =>
    add(name, description, async (input) => {
      const found = await open(input.project)
      return withOpenIds(context, found.id, await run(found, input))
    })

  add(
    'list_projects',
    {
      title: 'List projects',
      description:
        'The projects you can read, with their organization and the services and environments in each. Start here, because the other tools need a project.',
      input: z.object({}),
    },
    async () => {
      const [projects, joined] = await Promise.all([
        listProjects(context, userId),
        listOrganizations(postgres, userId),
      ])
      const organizationOf = new Map(joined.map(({ id, name }) => [id, name]))
      return {
        projects: projects
          .filter(canRead)
          .map(({ slug, name, organizationId, sample, services, environments }) => ({
            project: slug,
            name,
            organization: organizationOf.get(organizationId),
            isSampleData: sample !== null,
            services,
            environments,
          })),
      }
    },
  )

  addForProject(
    'get_overview',
    {
      title: 'Get overview',
      description:
        'How a project is doing. `situation` is the one thing to know right now, the worst first, whatever the range: an address is `down`, requests or jobs are `failing` (`count` and `failures` of the last `minutes`), it is `silent` although it `usual`ly gets that many at this time, routes `regressed` after a deploy (see `regressions`), open `issues`, firing `alerts`, `unsure` when too few requests failed to tell, `unchecked` when the fault is with Vittas and says nothing about the app (`why`: its `disk` is full and nothing new is stored, it `stopped`, or it is `behind`), `quiet` when nothing came in and nobody knows if that is normal, and else `fine`. The rest is about the range: requests, latency (p50 and p95) and failure rate, compared with the period before. Requests and background jobs are never counted together: `work` says which of the two the numbers are about, and `leftOut` how many there were of the other kind. Each service has the numbers of both, null without any. Their `layers` say where a typical one (`p50`) and a slow one (`p95`, null with fewer than 20) spend their time in that service, in milliseconds. Also the routes that a recent deploy made slower or less reliable and that still are, each with a request that shows it. Their `after` is about the time in `measured`, and an issue about the same route has the numbers of when it began.',
      input: z.object({ project, range, environment, service }),
    },
    async (found, input) => {
      const now = Date.now()
      const [overview, signs] = await Promise.all([
        overviewOf(clickhouse, found, input),
        signsOf(context, found, input, now),
      ])
      return {
        situation: shortSituationOf(situationOf(signs, now)),
        ...overview,
        regressions: signs.insights.map(({ deploy, route, measured, sampleTraceId }) => ({
          deploy: { ...nameOf(deploy), service: deploy.service, environment: deploy.environment },
          ...route,
          measured,
          traceId: sampleTraceId,
        })),
      }
    },
  )

  addForProject(
    'list_issues',
    {
      title: 'List issues',
      description:
        'What Vittas found to be wrong: grouped errors, routes that got slower or fail more after a deploy, repeated queries and slow dependencies. Most recently seen first, and errors that the app handled last. One that happens again while you go through the pages moves to the first page. `impact` is what an error did: `failed` made a request or job fail, `uncaught` was caught by no code, which ends the task, the thread or the whole process that ran into it, `handled` was caught while the request went on, and `unknown` counts as one that did harm, because its request or job still runs or never arrived. `lastDay` is how often an error happened in the last 24 hours and how many requests failed because of it. Open one with get_issue.',
      input: z.object({
        project,
        environment,
        service,
        status: IssueViewSchema.default('open').describe(
          '`background` are open errors that a library ran into by itself, outside of any request',
        ),
        kind: IssueKindSchema.optional(),
        ...paging,
      }),
    },
    async ({ id }, { status, limit, project, ...selection }) => {
      const { items, counts, total, next } = await listIssues(postgres, id, {
        ...selection,
        view: status,
        pageSize: limit,
      })
      const errors = items.filter(({ kind }) => kind === 'error')
      const [lastDay, labels] = await Promise.all([
        lastDayOf(
          context,
          id,
          errors.map((issue) => issue.id),
        ),
        routeLabelsOf(clickhouse, id, [...new Set(items.flatMap(({ routeId }) => routeId ?? []))]),
      ])
      return {
        total,
        next,
        inBackground: counts.background,
        issues: items.map((issue) => ({
          ...summaryOf(issue),
          route: labels.get(issue.routeId ?? ''),
          lastDay: lastDay.get(issue.id),
        })),
      }
    },
  )

  addForProject(
    'get_issue',
    {
      title: 'Get issue',
      description:
        'Everything Vittas knows about the cause of one issue: the measured evidence, the deploy it suspects, the last deploy before it whether that has to do with it or not, and the explanation, if someone asked for one. The statements of an explanation cite `citedEvidence` by its `id`, such as E1. An error also has its stack trace, messages, recent requests, the logs right before it, and for the last 24 hours how often it happened, where, in how many requests, and how many of those failed because of it. `elsewhere` are the other environments with the same error, which is another issue there.',
      input: z.object({
        project,
        issue: z.uuid().describe('The `id` from list_issues, or any `issue`'),
      }),
    },
    async (found, input) => {
      const detail = await issueDetailOf(postgres, found.id, input.issue)
      if (!detail) throw missing('issue', 'list_issues')
      const { fingerprint, deployBefore, ...issue } = detail
      const [{ explanation }, error] = await Promise.all([
        explanationOf(context, found, issue.id),
        issue.kind === 'error' ? errorDetailOf(context, found.id, fingerprint) : null,
      ])
      return {
        ...issue,
        evidence: issue.evidence.map((item) => toEvidence(issue.kind, item)),
        deployBefore: deployBefore && nameOf(deployBefore),
        explanation: explanation && toExplanation(issue.kind, explanation),
        error: error && {
          lastDay: { ...error.occurrences, requests: error.requests },
          elsewhere: error.elsewhere,
          latestProcess: error.process,
          messages: error.rawMessages,
          stack: error.stack,
          logsBefore: shortLogOf(error.logsBefore),
          requests: error.traces,
        },
        url: linkTo(`/issues/${issue.id}`, found),
      }
    },
  )

  addForProject(
    'list_routes',
    {
      title: 'List routes',
      description:
        'At most 50 routes or background jobs with their number of calls, p50, p95 and failure rate. `counts` says how many there are in each `list`, and `q` finds the others. `layers` says in which layer of the framework a typical request (`p50`) and a slow one (`p95`, null with fewer than 20 requests) spend their time. Durations are in milliseconds, and for a stream, such as server-sent events or a WebSocket, they are until its answer began. `streams` says how many answers were streams and how long they stayed open after that. Open one with get_route.',
      input: z.object({
        project,
        range,
        environment,
        service,
        q: z.string().max(200).optional().describe('Part of a method and path, to find one of many'),
        method,
        list: RouteGroupSchema.default('routes').describe(
          '`internal` are the routes that only other services of this system call, and `healthChecks` are counted nowhere else',
        ),
        sort: z.enum(['p95', 'count', 'errorRate']).default('p95').describe('The highest comes first'),
      }),
    },
    async (found, input) => {
      const { routes, counts } = await listRoutes(clickhouse, found, { ...input, order: 'desc' }, LISTED)
      return { counts, routes: routes.map(({ trend, ...route }) => route) }
    },
  )

  addForProject(
    'get_route',
    {
      title: 'Get route',
      description: 'One route with its slowest requests and its latest failed requests.',
      input: z.object({
        project,
        range,
        environment,
        route: z.string().describe('The `id` from list_routes, or any `routeId`'),
      }),
    },
    async (found, input) => {
      const detail = await routeDetailOf(clickhouse, found, input.route, input)
      if (!detail) throw missing('route', 'list_routes')
      const { trend, ...route } = detail.route
      return {
        ...detail,
        route,
        url: linkTo(`/routes/${route.id}`, found, { environment: input.environment ?? 'all' }),
      }
    },
  )

  addForProject(
    'search_requests',
    {
      title: 'Search requests',
      description:
        'Single requests that match the filters. Open the interesting ones with get_trace. A request with `sampled` false has no steps there. `duration` is how long the caller waited. For a stream, such as server-sent events or a WebSocket, that is until its answer began, and `openFor` is how long it stayed open after that. `issue` is why a request failed.',
      input: z.object({
        project,
        range,
        environment,
        service,
        q: z.string().max(200).optional().describe('Part of a method and path, or the start of a trace id'),
        status: RequestStatusSchema.optional().describe('`error` is a request that failed in the app'),
        route: z.string().optional().describe('The `id` from list_routes, or any `routeId`'),
        method,
        min: z.number().optional().describe('Only requests that took at least this many milliseconds'),
        sort: z.enum(['time', 'duration']).default('time').describe('The latest or the slowest comes first'),
        ...paging,
      }),
    },
    async (found, { limit, ...input }) => {
      const rows = await selectRequests(clickhouse, found, input, windowOf(input.range))
      return toAnswer(await pageOf(rows, { ...input, order: 'desc' }, limit))
    },
  )

  addForProject(
    'get_trace',
    {
      title: 'Get trace',
      description:
        'Where the time of one request went: every step in order, with its layer, duration, own time (`self`), query and error, then what the app wrote to its log meanwhile. A very long trace has only the steps that failed or took the most time, and a long log its most serious and latest lines. `measured` is what its code counted or timed in this request. `processes` is what each process that handled it reported about itself at that time, such as memory and processor use, with the usual value of its service. A metric with several parts, such as one for each database, has only the highest one, and `attributes` say which that is. `routeP50` is the usual duration of the same route. The `duration` and `layers` of a stream are only about the time until its answer began, and it stayed open for `openFor` after that, so its steps can be much longer.',
      input: z.object({
        project,
        trace: z.string().describe('The `id` of a request, or any `traceId`'),
      }),
    },
    async (found, input) => {
      const [trace, logs, metrics] = await Promise.all([
        traceOf(context, found.id, input.trace),
        traceLogsOf(clickhouse, found.id, input.trace),
        traceMetricsOf(clickhouse, found.id, input.trace),
      ])
      if (!trace) throw missing('trace', 'search_requests')
      const { spans, trace: request, deploy, routeP50 } = trace
      return {
        request,
        deploy: deploy && nameOf(deploy),
        routeP50,
        ...outlineOf(spans),
        logs: { total: logs.total, lines: shortLogOf(logs.items.map((log) => ({ ...log, traceId: null }))) },
        measured: metrics.measured.slice(0, LISTED),
        processes: metrics.processes,
        url: linkTo(`/traces/${request.id}`, found),
      }
    },
  )

  addForProject(
    'search_logs',
    {
      title: 'Search logs',
      description:
        'What the apps wrote to their logs, latest first. The same line several times in a row is there once, with how many `times`, and the `ts` and `traceId` of the latest. An `error` in a line has the place in the code `at` which it failed. A line with a `traceId` was written during a request, which get_trace opens, and `requestError` is what went wrong in that request.',
      input: LogFilterSchema.extend({
        project,
        range,
        environment,
        service,
        q: LogFilterSchema.shape.q.describe(
          'Text in the message, the attributes or the name of the logger, or a whole trace id',
        ),
        level: LogFilterSchema.shape.level.describe('This level and everything more serious'),
        ...paging,
      }),
    },
    async ({ id }, { limit, ...input }) => {
      const found = await logPageOf(
        selectLogs(clickhouse, id, input, windowOf(input.range)),
        input.page,
        limit,
      )
      const { items, ...page } = toAnswer(await withErrors(clickhouse, id, found))
      return { ...page, lines: linesOf(items) }
    },
  )

  addForProject(
    'list_metrics',
    {
      title: 'List metrics',
      description:
        'Numbers that the apps report again and again, such as memory, processor use, event loop delay and what they count themselves, each with one value for the whole period: the average of a gauge or an amount, how much a counter grew, or the p95 of a histogram. Open one with get_metric.',
      input: z.object({ project, range, environment, service }),
    },
    async ({ id }, input) => {
      const { metrics, hidden } = await listMetrics(clickhouse, id, input)
      return { total: metrics.length + hidden, metrics: metrics.map(({ trend, ...metric }) => metric) }
    },
  )

  addForProject(
    'get_metric',
    {
      title: 'Get metric',
      description:
        'One metric over time. `values` has one value for each period of `bucketMs`, starting at `from`, and null where nothing was measured. The deploys of that time are there too. `examples` are single measurements and the request each was taken in, which get_trace opens: the highest ones of a histogram, or the latest ones of a counter.',
      input: z.object({
        project,
        range,
        environment,
        service,
        metric: z.string().describe('The `name` from list_metrics'),
        by: z.string().optional().describe('Splits it into lines: `none` or one of `dimensions`'),
      }),
    },
    async ({ id }, input) => {
      const metric = await metricOf(context, id, input.metric, input)
      if (!metric) throw missing('metric', 'list_metrics')
      return {
        ...metric,
        from: new Date(metric.from).toISOString(),
        deploys: metric.deploys.map((deploy) => ({ ...nameOf(deploy), service: deploy.service })),
      }
    },
  )

  addForProject(
    'list_deploys',
    {
      title: 'List deploys',
      description:
        'The latest deploys of the last 7 days, newest first, with the routes that changed after each one and the errors that started with it. `total` is how many there were, which can be more than are listed. A version that went live again, such as after a rollback, is there several times. Open one with get_deploy.',
      input: z.object({ project, environment, service }),
    },
    async (found, input) => {
      const { total, deploys } = await comparedDeploysOf(context, found, input)
      return {
        total,
        deploys: deploys.map(({ deploy: { filesChanged, ...deploy }, routes, newErrors }) => ({
          ...deploy,
          changedRoutes: routes
            .filter(({ verdict }) => verdict !== 'same' && verdict !== 'unsure')
            .map((route) => ({
              routeId: route.routeId,
              route: routeLabel(route),
              verdict: route.verdict,
            })),
          newErrors,
        })),
      }
    },
  )

  addForProject(
    'get_deploy',
    {
      title: 'Get deploy',
      description:
        'One deploy: its commit and changed files, the errors that started with it, and every route through its service compared before and after it, the ones that got worse first. `unsure` means too few requests to tell, or a speed that goes up and down too much by itself.',
      input: z.object({
        project,
        deploy: z.uuid().describe('The `id` of a deploy, from list_deploys or any other tool'),
      }),
    },
    async (found, input) => {
      const detail = await deployDetailOf(context, found, input.deploy)
      if (!detail) throw missing('deploy', 'list_deploys')
      return {
        ...detail,
        url: linkTo(`/deploys/${input.deploy}`, found),
      }
    },
  )

  addForProject(
    'list_alerts',
    {
      title: 'List alerts',
      description:
        'The times an alert rule about failures, response time or uptime went off, newest first, with what its message said: the limit, the deploys shortly before, the errors or routes behind it, or the address that was down. One without `endedAt` is still going on. `peak` is the worst value, in milliseconds for p95 and percent for errorRate. Rules about new issues are not here, because list_issues has the issues themselves.',
      input: z.object({ project, range }),
    },
    async (found, input) => ({
      alerts: await alertsOf(postgres, found.id, windowOf(input.range), LISTED),
      url: linkTo('/alerts', found),
    }),
  )

  addForProject(
    'list_uptime',
    {
      title: 'List uptime',
      description:
        'The addresses that Vittas calls every few minutes to see whether they answer. `status` is `failing` after one failed check and `down` after the next one, and `unknown` when Vittas itself could not check. `uptime` is the share of checks that got an answer, from 0 to 1, over as long as they are kept. `failures` are the half hours of the last 24 hours with failed checks.',
      input: z.object({ project }),
    },
    async (found) => ({
      addresses: await uptimeOf(postgres, found.id),
      url: linkTo('/uptime', found),
    }),
  )
}
