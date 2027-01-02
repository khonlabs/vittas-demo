import { z } from 'zod'
import { LayerSchema } from './common'
import { DeploySchema } from './deploy'
import { LogLevelSchema } from './log'
import { StackFrameSchema, TraceSummarySchema } from './trace'

/** How many identical queries in one step count as repeated. The trace page and the detector use the same limit. */
export const REPEATED_QUERY_MIN = 5

/** The evidence id that AI cites, such as E1 */
export const EvidenceIdSchema = z.string().regex(/^E\d+$/)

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
 * Everything that the AI can get. What a detector did not store is read when someone asks, and kept only with
 * that explanation or answer.
 */
export const AiEvidenceSchema = z.discriminatedUnion('type', [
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
  /** The request or job that someone asks about, or an example of the issue */
  z.object({
    id: EvidenceIdSchema,
    type: z.literal('request'),
    trace: TraceSummarySchema,
    /** Median of its route in the day before */
    usualMs: z.number(),
    /** How many of its steps are not in the evidence, because there were too many to read */
    otherSteps: z.number(),
  }),
  /** What the code did in that request, one step at a time and in order */
  z.object({
    id: EvidenceIdSchema,
    type: z.literal('step'),
    traceId: z.string(),
    spanId: z.string(),
    /** Its name in the code, or the query without its values */
    label: z.string(),
    isQuery: z.boolean(),
    service: z.string(),
    layer: LayerSchema,
    /** What the framework itself calls it, such as preHandler hook. Empty when the app did not say. */
    native: z.string(),
    /** The label of the step that it ran in. Null for the outermost one. */
    inside: z.string().nullable(),
    /** Counted from the start of the request */
    startMs: z.number(),
    durationMs: z.number(),
    /** Time not spent in the steps inside of it */
    selfMs: z.number(),
    /** The same query one after another is one step, with the times added up */
    times: z.number(),
    failed: z.boolean(),
    /** Came from a queue, so the request did not wait for it */
    queued: z.boolean(),
    /** What a called service answered */
    status: z.number().nullable(),
  }),
  z.object({
    id: EvidenceIdSchema,
    type: z.literal('request_logs'),
    /** How many it wrote. Higher than the number of lines when there were too many. */
    total: z.number(),
    lines: z.array(z.object({ level: LogLevelSchema, message: z.string(), afterMs: z.number() })),
  }),
])
export type AiEvidence = z.infer<typeof AiEvidenceSchema>
