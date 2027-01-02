import type { McpServer, ToolCallback } from '@modelcontextprotocol/server'
import {
  type Issue,
  IssueKindSchema,
  IssueViewSchema,
  LogFilterSchema,
  RequestStatusSchema,
} from '@vittas/contracts'
import { pageLink, windowOf } from '@vittas/core'
import { z } from 'zod'
import type { Context } from '../context'
import { projectFor } from '../queries/access'
import { comparedDeploysOf, deployDetailOf } from '../queries/deploys'
import { errorDetailOf } from '../queries/errors'
import { explanationOf } from '../queries/explanations'
import { insightsOf } from '../queries/insights'
import { issueDetailOf, listIssues } from '../queries/issues'
import { logPageOf, selectLogs, traceLogsOf } from '../queries/logs'
import { listMetrics, metricOf } from '../queries/metrics'
import { listOrganizations } from '../queries/organizations'
import { overviewOf } from '../queries/overview'
import { listProjects } from '../queries/projects'
import { pageOf, selectRequests } from '../queries/requests'
import { listRoutes, routeDetailOf } from '../queries/routes'
import { traceOf } from '../queries/trace'
import { traceMetricsOf } from '../queries/trace-metrics'
import { toText } from './answer'
import { outlineOf } from './outline'
import { PeriodSchema } from './period'

/** More rows than this fill the memory of an assistant without helping it choose. */
const LISTED = 50

/** Something the assistant can correct, so its message says what to do next. */
class ToolError extends Error {}

const missing = (what: string, tool: string) =>
  new ToolError(`There is no such ${what}. It may have expired. Use ${tool} to find one.`)

const project = z.string().describe('The `project` value from list_projects')
const environment = z
  .string()
  .optional()
  .describe('Only this environment, such as production. Leave it out for all of them together.')
const service = z.string().optional().describe('Only this service. Leave it out for all services.')
const range = PeriodSchema.default('24h')
const page = z.number().int().min(1).default(1)

/** Enough to choose an issue. Its evidence comes with get_issue. */
const summaryOf = ({ evidence, fingerprint, suspectDeploy, ...issue }: Issue) => ({
  ...issue,
  suspectDeploy: suspectDeploy && { id: suspectDeploy.id, version: suspectDeploy.version },
})

/** Who an assistant reads for, and the organizations this user chose for it */
export type Reader = { userId: string; organizations: string[] }

/**
 * What an AI assistant can do for one user. Every tool only reads, and finds projects through the memberships of the user,
 * the same way as the web app does, but only in the organizations that the user chose.
 */
export function registerTools(server: McpServer, context: Context, { userId, organizations }: Reader) {
  const { clickhouse, postgres, log, mcpUrl } = context

  type Description<Input> = { title: string; description: string; input: Input }

  const add = <Input extends z.ZodObject>(
    name: string,
    { title, description, input }: Description<Input>,
    run: (input: z.output<Input>) => Promise<unknown>,
  ) => {
    const answer = async (args: z.output<Input>) => {
      try {
        return { content: [{ type: 'text', text: toText(await run(args)) }] }
      } catch (error) {
        const expected = error instanceof ToolError
        if (!expected) log.error('An MCP tool failed', { tool: name, error })
        const text = expected ? error.message : 'Something went wrong in Vittas. Try again later.'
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

  const linkTo = (path: string, slug: string, search: Record<string, string> = {}) =>
    pageLink(mcpUrl!, path, { project: slug, ...search })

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
      return projects
        .filter(canRead)
        .map(({ slug, name, organizationId, sample, services, environments }) => ({
          project: slug,
          name,
          organization: organizationOf.get(organizationId),
          isSampleData: sample !== null,
          services,
          environments,
        }))
    },
  )

  add(
    'get_overview',
    {
      title: 'Get overview',
      description:
        'How a project is doing: requests, latency (p50 and p95) and failure rate, compared with the period before, for each service too. Also the routes that a recent deploy made slower or less reliable and that still are.',
      input: z.object({ project, range, environment, service }),
    },
    async (input) => {
      const found = await open(input.project)
      const [overview, regressions] = await Promise.all([
        overviewOf(clickhouse, found, input),
        insightsOf(context, found, { ...input, ...windowOf(input.range) }),
      ])
      return { ...overview, regressions }
    },
  )

  add(
    'list_issues',
    {
      title: 'List issues',
      description:
        'What Vittas found to be wrong: grouped errors, routes that got slower or fail more after a deploy, repeated queries and slow dependencies. Most recently seen first, and errors that the app handled last. `impact` is what an error did: `failed` made a request or job fail, `uncaught` was caught by no code and normally ends the process, `handled` was caught while the request went on, and `unknown` counts as one that did harm.',
      input: z.object({
        project,
        environment,
        service,
        status: IssueViewSchema.default('open').describe(
          '`background` are open errors that a library ran into by itself, outside of any request',
        ),
        kind: IssueKindSchema.optional(),
        page,
      }),
    },
    async ({ status, project, ...selection }) => {
      const { id } = await open(project)
      const { items, counts } = await listIssues(postgres, id, {
        ...selection,
        view: status,
        pageSize: LISTED,
      })
      return { total: counts[status], inBackground: counts.background, issues: items.map(summaryOf) }
    },
  )

  add(
    'get_issue',
    {
      title: 'Get issue',
      description:
        'Everything Vittas knows about the cause of one issue: the measured evidence, the deploy it suspects and the explanation, if someone asked for one. An error also has its stack trace, messages, recent requests, the logs right before it, and for the last 24 hours how often it happened, where, in how many requests, and how many of those failed because of it. `elsewhere` are the other environments with the same error, which is another issue there.',
      input: z.object({ project, issue: z.uuid().describe('The `id` from list_issues') }),
    },
    async (input) => {
      const found = await open(input.project)
      const issue = await issueDetailOf(postgres, found.id, input.issue)
      if (!issue) throw missing('issue', 'list_issues')
      const [{ explanation }, error] = await Promise.all([
        explanationOf(context, found, issue.id),
        issue.kind === 'error' ? errorDetailOf(context, found.id, issue.fingerprint) : null,
      ])
      return {
        ...issue,
        explanation: explanation && { outdated: explanation.outdated, ...explanation.content },
        error: error && {
          lastDay: { ...error.occurrences, requests: error.requests },
          elsewhere: error.elsewhere.map(({ environment, lastSeen }) => ({ environment, lastSeen })),
          latestProcess: error.process,
          messages: error.rawMessages,
          stack: error.stack,
          logsBefore: error.logsBefore,
          requests: error.traces,
        },
        url: linkTo(`/issues/${issue.id}`, input.project),
      }
    },
  )

  add(
    'list_routes',
    {
      title: 'List routes',
      description:
        'Routes and background jobs with their number of calls, p50, p95, failure rate and average time in each layer of the framework. Durations are in milliseconds, and for a stream, such as server-sent events or a WebSocket, they are until its answer began. `streams` says how many answers were streams and how long they stayed open after that.',
      input: z.object({
        project,
        range,
        environment,
        service,
        sort: z.enum(['p95', 'count', 'errorRate']).default('p95').describe('The highest comes first'),
      }),
    },
    async ({ sort, ...input }) => {
      const routes = await listRoutes(clickhouse, await open(input.project), input)
      const sorted = routes.toSorted((a, b) => b[sort] - a[sort])
      return { total: routes.length, routes: sorted.slice(0, LISTED).map(({ trend, ...route }) => route) }
    },
  )

  add(
    'get_route',
    {
      title: 'Get route',
      description: 'One route with its slowest requests and its latest failed requests.',
      input: z.object({
        project,
        range,
        environment,
        route: z.string().describe('The `id` from list_routes'),
      }),
    },
    async (input) => {
      const detail = await routeDetailOf(clickhouse, await open(input.project), input.route, input)
      if (!detail) throw missing('route', 'list_routes')
      const { trend, ...route } = detail.route
      return {
        ...detail,
        route,
        url: linkTo(`/routes/${route.id}`, input.project, { environment: input.environment ?? 'all' }),
      }
    },
  )

  add(
    'search_requests',
    {
      title: 'Search requests',
      description:
        'Single requests that match the filters. Open the interesting ones with get_trace. A request with `sampled` false has no trace. `duration` is how long the caller waited. For a stream, such as server-sent events or a WebSocket, that is until its answer began, and `openFor` is how long it stayed open after that.',
      input: z.object({
        project,
        range,
        environment,
        service,
        q: z.string().max(200).optional().describe('Part of a method and path, or the start of a trace id'),
        status: RequestStatusSchema.optional().describe('`error` is a request that failed in the app'),
        route: z.string().optional().describe('The `id` from list_routes'),
        min: z.number().optional().describe('Only requests that took at least this many milliseconds'),
        sort: z.enum(['time', 'duration']).default('time').describe('The latest or the slowest comes first'),
        page,
      }),
    },
    async (input) => {
      const rows = await selectRequests(clickhouse, await open(input.project), input, windowOf(input.range))
      return pageOf(rows, { ...input, order: 'desc' })
    },
  )

  add(
    'get_trace',
    {
      title: 'Get trace',
      description:
        'Where the time of one request went: every step in order, with its layer, duration, own time (`self`), query and error, then what the app wrote to its log meanwhile. `measured` is what its code counted or timed in this request. `processes` is what each process that handled it reported about itself at that time, such as memory and processor use, with the usual value of its service. A metric with several parts, such as one for each database, has only the highest one, and `attributes` say which that is. `routeP50` is the usual duration of the same route. The `duration` and `layers` of a stream are only about the time until its answer began, and it stayed open for `openFor` after that, so its steps can be much longer.',
      input: z.object({
        project,
        trace: z.string().describe('The `id` of a request, or a `traceId` from evidence'),
      }),
    },
    async (input) => {
      const { id } = await open(input.project)
      const [trace, logs, metrics] = await Promise.all([
        traceOf(context, id, input.trace),
        traceLogsOf(clickhouse, id, input.trace),
        traceMetricsOf(clickhouse, id, input.trace),
      ])
      if (!trace) throw missing('trace', 'search_requests')
      const { spans, trace: request, ...detail } = trace
      return {
        request,
        ...detail,
        ...outlineOf(spans),
        logs: { total: logs.total, items: logs.items.slice(0, LISTED) },
        measured: metrics.measured.slice(0, LISTED),
        processes: metrics.processes,
        url: linkTo(`/traces/${request.id}`, input.project),
      }
    },
  )

  add(
    'search_logs',
    {
      title: 'Search logs',
      description:
        'What the apps wrote to their logs, latest first. A line with a `traceId` was written during a request, which get_trace opens.',
      input: LogFilterSchema.extend({
        project,
        range,
        environment,
        service,
        q: LogFilterSchema.shape.q.describe(
          'Text in the message, the attributes or the name of the logger, or a whole trace id',
        ),
        level: LogFilterSchema.shape.level.describe('This level and everything more serious'),
        page,
      }),
    },
    async (input) => {
      const { id } = await open(input.project)
      return logPageOf(selectLogs(clickhouse, id, input, windowOf(input.range)), input.page, LISTED)
    },
  )

  add(
    'list_metrics',
    {
      title: 'List metrics',
      description:
        'Numbers that the apps report again and again, such as memory, processor use, event loop delay and what they count themselves, each with one value for the whole period: the average of a gauge or an amount, how much a counter grew, or the p95 of a histogram.',
      input: z.object({ project, range, environment, service }),
    },
    async (input) => {
      const { id } = await open(input.project)
      const { metrics, hidden } = await listMetrics(clickhouse, id, input)
      return { total: metrics.length + hidden, metrics: metrics.map(({ trend, ...metric }) => metric) }
    },
  )

  add(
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
    async (input) => {
      const { id } = await open(input.project)
      const metric = await metricOf(context, id, input.metric, input)
      if (!metric) throw missing('metric', 'list_metrics')
      return { ...metric, from: new Date(metric.from).toISOString() }
    },
  )

  add(
    'list_deploys',
    {
      title: 'List deploys',
      description:
        'The latest deploys of the last 7 days, newest first, with the routes that changed after each one and the errors that started with it. `total` is how many there were, which can be more than are listed. A version that went live again, such as after a rollback, is there several times.',
      input: z.object({ project, environment, service }),
    },
    async (input) => {
      const { total, deploys } = await comparedDeploysOf(context, await open(input.project), input)
      return {
        total,
        deploys: deploys.map(({ deploy: { filesChanged, ...deploy }, routes, newErrors }) => ({
          ...deploy,
          changedRoutes: routes
            .filter(({ verdict }) => verdict !== 'same' && verdict !== 'unsure')
            .map(({ method, path, verdict }) => ({ route: `${method} ${path}`, verdict })),
          newErrors,
        })),
      }
    },
  )

  add(
    'get_deploy',
    {
      title: 'Get deploy',
      description:
        'One deploy: its commit and changed files, and every route through its service compared before and after it. `unsure` means too few requests to tell, or a speed that goes up and down too much by itself.',
      input: z.object({ project, deploy: z.uuid().describe('The `id` from list_deploys') }),
    },
    async (input) => {
      const detail = await deployDetailOf(context, await open(input.project), input.deploy)
      if (!detail) throw missing('deploy', 'list_deploys')
      return { ...detail, url: linkTo(`/deploys/${input.deploy}`, input.project) }
    },
  )
}
