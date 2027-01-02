import { z } from 'zod'
import { LayerSchema } from './common'
import { DeploySchema } from './deploy'
import { ErrorImpactSchema, IssueStatusSchema } from './issue'
import { LogSchema } from './log'
import { StackFrameSchema, TraceSummarySchema } from './trace'

/** Errors with the same fingerprint. The status comes from the issue whose kind is `error`. */
export const ErrorGroupSchema = z.object({
  fingerprint: z.string(),
  type: z.string(),
  message: z.string(),
  service: z.string(),
  environment: z.string(),
  layer: LayerSchema,
  native: z.string(),
  thrownIn: z.string(),
  routeId: z.string(),
  method: z.string(),
  path: z.string(),
  /** Count in the last 24 hours */
  count: z.number(),
  firstSeen: z.number(),
  lastSeen: z.number(),
  trend: z.array(z.number()),
  status: IssueStatusSchema,
  impact: ErrorImpactSchema,
  /** When it happened again after being resolved */
  reopenedAt: z.number().nullable(),
  /** When requests began to fail because of it, after the app had handled it until then */
  worsenedAt: z.number().nullable(),
  suspectDeploy: DeploySchema.nullable(),
})
export type ErrorGroup = z.infer<typeof ErrorGroupSchema>

/** What decides whether two errors are the same issue, besides the service and the environment */
export const GroupingSchema = z.object({
  type: z.string(),
  /** The message with one-off values replaced. Null when the message is all data and cannot tell errors apart. */
  message: z.string().nullable(),
  /** The app function that failed, followed by its caller when it failed in shared code */
  place: z.array(z.string()),
  /** Used instead when the failing code has no function name */
  route: z.string().nullable(),
})
export type Grouping = z.infer<typeof GroupingSchema>

const ValueCountSchema = z.object({ value: z.string(), count: z.number() })

/** The process that an error happened in. Not every SDK tells all of it, so each part can be empty or 0. */
export const ProcessSchema = z.object({
  /** Name of the machine or container */
  host: z.string(),
  /** Such as `node 22.15.0` */
  runtime: z.string(),
  /** How long the process had been running */
  uptimeMs: z.number(),
})
export type Process = z.infer<typeof ProcessSchema>

/** Where it happened in the last 24 hours. Each list has the most common values, and adds up to less than `count` when there are more. */
export const OccurrencesSchema = z.object({
  count: z.number(),
  /** How many of them no code caught, which normally ends the process */
  uncaught: z.number(),
  /** Empty for an app that sends no version */
  versions: z.array(ValueCountSchema),
  /** Empty route ID for errors outside a request */
  routes: z.array(z.object({ routeId: z.string(), method: z.string(), path: z.string(), count: z.number() })),
})
export type Occurrences = z.infer<typeof OccurrencesSchema>

export const ErrorDetailSchema = z.object({
  group: ErrorGroupSchema,
  /** Null for the first few seconds, before the worker has saved it as an issue */
  issueId: z.string().nullable(),
  stack: z.array(StackFrameSchema),
  /** Different raw messages that were merged into this group */
  rawMessages: z.array(z.string()),
  grouping: GroupingSchema,
  /** Its messages differ in a word or two that no rule leaves out, which Vittas learned from seeing enough of them */
  learned: z.boolean(),
  buckets: z.array(z.object({ ts: z.number(), count: z.number() })),
  bucketMs: z.number(),
  occurrences: OccurrencesSchema,
  /** The last deploy before it started, whether it has to do with it or not */
  deployBefore: DeploySchema.nullable(),
  /** The same error in the other environments of the project, each with its own page and status */
  elsewhere: z.array(ErrorGroupSchema.pick({ environment: true, fingerprint: true, lastSeen: true })),
  /** Where the latest occurrence ran */
  process: ProcessSchema,
  /** Requests and jobs it happened in during the last 24 hours, and how many of them failed because of it */
  requests: z.object({ total: z.number(), failed: z.number() }),
  /** What the app wrote until the latest occurrence, in order */
  logsBefore: z.array(LogSchema),
  traces: z.array(TraceSummarySchema),
})
export type ErrorDetail = z.infer<typeof ErrorDetailSchema>
