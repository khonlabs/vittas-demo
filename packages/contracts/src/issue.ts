import { z } from 'zod'
import { AiSetting } from './ai-setting'
import { ScopeQuerySchema, SearchTextSchema } from './common'
import { DeploySchema } from './deploy'
import { LogLevelSchema } from './log'
import { PageAddressSchema, pageSchema } from './page'
import { StackFrameSchema } from './trace'

export const IssueKindSchema = z.enum([
  /** Exceptions with the same fingerprint */
  'error',
  /** A route got slower after a deploy, with the deploy as suspect only when it happened at that moment */
  'latency_regression',
  /** A route failed more often after a deploy, with the same rule for the suspect */
  'error_rate_regression',
  /** The same query many times in one request */
  'repeated_query',
  /** Most of the time is spent waiting for an external service */
  'slow_dependency',
])
export type IssueKind = z.infer<typeof IssueKindSchema>

export const IssueStatusSchema = z.enum(['open', 'resolved', 'ignored'])
export type IssueStatus = z.infer<typeof IssueStatusSchema>

/** What an error did to the work it happened in, the worst last */
export const ErrorImpactSchema = z.enum([
  /** Nobody asked for the work, and a library went on by itself, such as one that connects again */
  'background',
  /** The app caught it, and the request or job was fine or failed because of something else */
  'handled',
  /** What was around it isn't known, such as in a request that still runs. Counts as one that did harm. */
  'unknown',
  /** A request or job failed because of it */
  'failed',
  /** No code caught it, which ends the task, the thread or the whole process that ran into it */
  'uncaught',
])
export type ErrorImpact = z.infer<typeof ErrorImpactSchema>

/** How many identical queries in one step count as repeated. The trace page and the detector use the same limit. */
export const REPEATED_QUERY_MIN = 5

/** The evidence id that explanations cite, such as E1 */
const EvidenceIdSchema = z.string().regex(/^E\d+$/)

/**
 * A fact measured by a detector. Stored as a snapshot, so it can still be read after telemetry expires.
 * The UI and the AI use the same set, so the AI can only cite what the user can open.
 */
export const EvidenceSchema = z.discriminatedUnion('type', [
  z.object({
    id: EvidenceIdSchema,
    type: z.literal('metric'),
    metric: z.enum(['p95', 'error_rate', 'layer_time']),
    label: z.string(),
    unit: z.enum(['ms', 'ratio']),
    before: z.number(),
    after: z.number(),
    sampleSize: z.object({ before: z.number(), after: z.number() }),
  }),
  z.object({ id: EvidenceIdSchema, type: z.literal('deployment'), deploy: DeploySchema }),
  z.object({
    id: EvidenceIdSchema,
    type: z.literal('span'),
    traceId: z.string(),
    spanId: z.string(),
    label: z.string(),
    durationMs: z.number(),
  }),
  z.object({
    id: EvidenceIdSchema,
    type: z.literal('repeated_query'),
    traceId: z.string(),
    statement: z.string(),
    count: z.number(),
    totalMs: z.number(),
  }),
  z.object({
    id: EvidenceIdSchema,
    type: z.literal('exception'),
    traceId: z.string(),
    fingerprint: z.string(),
    exceptionType: z.string(),
    message: z.string(),
    thrownIn: z.string(),
    /** How often in the compared period. Null on the issue of the error itself, which keeps happening and has live counts. */
    count: z.number().nullable(),
    /** Places in the app's code, starting where it failed. Empty when the app sent no stack trace. */
    stack: z.array(StackFrameSchema),
  }),
  z.object({
    id: EvidenceIdSchema,
    type: z.literal('dependency'),
    /** What it waits for, such as a host name */
    target: z.string(),
    /** The routes that wait for it, starting with the one that had the most slow requests. The numbers are about that one. */
    routes: z.array(z.string()).min(1),
    /** Median time that one request spends waiting */
    typicalMs: z.number(),
    /** Share of the whole request spent waiting */
    share: z.number(),
    /** Median in a normal period. Null means it was this slow for the whole period. */
    usualMs: z.number().nullable(),
    sampleSize: z.number(),
  }),
])
export type Evidence = z.infer<typeof EvidenceSchema>

/**
 * What the AI gets on top of the stored evidence. It changes every minute, so it is read when someone asks
 * and kept only with that explanation.
 */
export const ExplanationEvidenceSchema = z.discriminatedUnion('type', [
  ...EvidenceSchema.options,
  z.object({
    id: EvidenceIdSchema,
    type: z.literal('occurrences'),
    /** The first time, or when it came back or began to fail requests */
    startedAt: z.number(),
    lastSeen: z.number(),
    askedAt: z.number(),
    /** How many hours before `askedAt` the counts below are about */
    hours: z.number(),
    count: z.number(),
    /** How many of them no code caught */
    uncaught: z.number(),
    /** Requests and jobs it happened in, and how many of them failed because of it */
    requests: z.object({ total: z.number(), failed: z.number() }),
  }),
  z.object({
    id: EvidenceIdSchema,
    type: z.literal('logs'),
    /** What the app wrote until the latest occurrence, in order */
    lines: z.array(z.object({ level: LogLevelSchema, message: z.string(), beforeMs: z.number() })),
  }),
])
export type ExplanationEvidence = z.infer<typeof ExplanationEvidenceSchema>

/** Where the cause is. `deploy` is only offered to the AI when the evidence has one. */
export const CauseSchema = z.enum([
  /** What the suspected deploy changed */
  'deploy',
  /** Another service, a database or the network between them */
  'dependency',
  /** The app's own code or the data it got, whatever the deploy */
  'code',
  'unknown',
])
export type Cause = z.infer<typeof CauseSchema>

/** One statement with the evidence that supports it */
const CitedSchema = z.object({ text: z.string(), evidence: z.array(EvidenceIdSchema).min(1) })
export type Cited = z.infer<typeof CitedSchema>

/** The AI explanation. Every conclusion must cite evidence. What the evidence cannot tell goes in `unknowns`. */
export const ExplanationSchema = z.object({
  cause: CauseSchema,
  summary: CitedSchema,
  claims: z.array(CitedSchema).min(1),
  nextSteps: z.array(CitedSchema),
  unknowns: z.array(z.string()),
})
export type Explanation = z.infer<typeof ExplanationSchema>

export const ExplanationStatusSchema = z.enum(['pending', 'ready', 'failed'])

export const IssueExplanationSchema = z.object({
  model: z.string(),
  /** The evidence the AI saw. A new issue's evidence can still change, so ids in `content` refer only to this set. */
  evidence: z.array(ExplanationEvidenceSchema),
  content: ExplanationSchema,
  createdAt: z.number(),
  /** Evidence about something else was found after the AI explained it */
  outdated: z.boolean(),
})
export type IssueExplanation = z.infer<typeof IssueExplanationSchema>

export const ExplanationStateSchema = z.object({
  /** The AI that receives the evidence when the user asks. Null means the organization has not connected one yet. */
  ai: AiSetting.schema.pick({ provider: true, model: true }).nullable(),
  /** The latest one that passed the check against the evidence */
  explanation: IssueExplanationSchema.nullable(),
  /** A request newer than `explanation` that is waiting or has failed. The old one stays readable meanwhile. */
  attempt: z
    .object({
      status: ExplanationStatusSchema.exclude(['ready']),
      model: z.string(),
      error: z.string().nullable(),
      createdAt: z.number(),
    })
    .nullable(),
})
export type ExplanationState = z.infer<typeof ExplanationStateSchema>

export const IssueSchema = z.object({
  id: z.string(),
  kind: IssueKindSchema,
  fingerprint: z.string(),
  title: z.string(),
  status: IssueStatusSchema,
  service: z.string(),
  /** The same problem in another environment is another issue, because each one is deployed and fixed separately */
  environment: z.string(),
  routeId: z.string().nullable(),
  /** The worst that an error did since it was first seen or came back. Null for every other kind. */
  impact: ErrorImpactSchema.nullable(),
  evidence: z.array(EvidenceSchema),
  suspectDeploy: DeploySchema.nullable(),
  firstSeen: z.number(),
  lastSeen: z.number(),
  /** When it happened again after being resolved */
  reopenedAt: z.number().nullable(),
  /** When requests began to fail because of an error that the app had handled until then */
  worsenedAt: z.number().nullable(),
  /** When nobody resolved it, but newer requests no longer have the problem. Null for every other issue. */
  recoveredAt: z.number().nullable(),
})
export type Issue = z.infer<typeof IssueSchema>

/** An issue on a page of its own */
export const IssueDetailSchema = IssueSchema.extend({
  /** The last one before it started, whether it has to do with it or not */
  deployBefore: DeploySchema.nullable(),
})
export type IssueDetail = z.infer<typeof IssueDetailSchema>

/** The lists of issues. An error in the background is open too, but hurts nobody, so it waits in a list of its own. */
export const IssueViewSchema = z.enum(['open', 'background', 'resolved', 'ignored'])
export type IssueView = z.infer<typeof IssueViewSchema>

export const IssuesQuerySchema = ScopeQuerySchema.omit({ range: true }).extend({
  view: IssueViewSchema.default('open'),
  kind: IssueKindSchema.optional(),
  /** Part of the title, the message or the service */
  q: SearchTextSchema.optional(),
  page: PageAddressSchema.optional(),
})
export type IssuesQuery = z.infer<typeof IssuesQuerySchema>

/** The latest first. Of the open ones, errors that the app handled come after all others. */
export const IssuesPageSchema = pageSchema(IssueSchema).extend({
  view: IssueViewSchema,
  /** How many of each list match the filters */
  counts: z.record(IssueViewSchema, z.number()),
  /** The open ones of each service, whatever the list is filtered by */
  open: z.array(
    z.object({
      service: z.string(),
      count: z.number(),
      /** Requests fail because of them */
      broken: z.number(),
      /** Errors that the app handled, so they can wait */
      handled: z.number(),
      fromDeploy: z.number(),
    }),
  ),
})
export type IssuesPage = z.infer<typeof IssuesPageSchema>

export const UpdateIssueStatusInputSchema = z.object({ status: IssueStatusSchema })
