import { z } from 'zod'
import { AlertChannelsSchema, AlertTargetSchema, DeliverySchema } from './alert'

/** What is counted. A new kind of telemetry adds its name here and a view that writes to `usage_1d`. */
export const UsageKindSchema = z.enum(['span', 'request', 'job', 'log', 'metric', 'error'])
export type UsageKind = z.infer<typeof UsageKindSchema>

/** A month in UTC, such as "2026-12" */
export const MonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)

export const UsedSchema = z.object({
  records: z.number(),
  /** Before compression */
  bytes: z.number(),
})
export type Used = z.infer<typeof UsedSchema>

const UsedByKindSchema = z.record(UsageKindSchema, UsedSchema)
export type UsedByKind = z.infer<typeof UsedByKindSchema>

const ServiceUsageSchema = z.object({
  project: z.string(),
  service: z.string(),
  kinds: UsedByKindSchema,
})
export type ServiceUsage = z.infer<typeof ServiceUsageSchema>

const RouteUsageSchema = UsedSchema.extend({
  project: z.string(),
  service: z.string(),
  id: z.string(),
  method: z.string(),
  path: z.string(),
  /** How many requests or job runs. `records` also has their spans and errors. */
  calls: z.number(),
})
export type RouteUsage = z.infer<typeof RouteUsageSchema>

/** What one project, or all projects of an organization, stored in one month. Projects are given by slug. */
export const UsageSchema = z.object({
  month: MonthSchema,
  /** The first day that was ever counted, or null */
  since: z.iso.date().nullable(),
  /** Every day of the month, in UTC */
  days: z.array(z.object({ day: z.iso.date(), kinds: UsedByKindSchema })),
  /** Largest first */
  services: z.array(ServiceUsageSchema),
  /** The routes and jobs that stored the most, largest first */
  routes: z.array(RouteUsageSchema),
  /** Data that belongs to no request, so to no route either */
  noRoute: UsedSchema,
  /** Every month from the first one with data to this one, oldest first */
  months: z.array(UsedSchema.extend({ month: MonthSchema })),
  /** What the current month will probably end with. Null for a month that is over, and before the first full day. */
  estimatedBytes: z.number().nullable(),
})
export type Usage = z.infer<typeof UsageSchema>

export const OrganizationUsageSchema = UsageSchema.extend({ limitBytes: z.number().nullable() })
export type OrganizationUsage = z.infer<typeof OrganizationUsageSchema>

export const ProjectUsageSchema = UsageSchema.extend({
  /** What the other projects of the organization stored in the same month */
  otherProjectsBytes: z.number(),
})
export type ProjectUsage = z.infer<typeof ProjectUsageSchema>

export const USAGE_PERCENTS = [50, 80, 90, 100] as const
const UsagePercentSchema = z.literal(USAGE_PERCENTS)
export type UsagePercent = z.infer<typeof UsagePercentSchema>

export const BYTES_PER_GB = 1_000_000_000

/** How much an organization wants to store in a month. Vitthas says when it gets close, and never stops receiving data. */
export const UsageLimitSchema = z
  .object({
    limitBytes: z
      .int({ error: 'Enter the limit as a number' })
      .min(BYTES_PER_GB / 1000, 'The limit must be at least 0.001 GB')
      .max(BYTES_PER_GB * 1_000_000, 'The limit cannot be above 1,000,000 GB'),
    /** The shares of the limit that send a message */
    percents: z.array(UsagePercentSchema),
  })
  .and(
    z.discriminatedUnion('channel', [
      z.object({ channel: z.literal('none'), target: z.string() }),
      ...AlertTargetSchema.options,
    ]),
  )
  .refine(({ channel, percents }) => channel === 'none' || percents.length > 0, {
    path: ['percents'],
    error: 'Choose at least one',
  })
export type UsageLimit = z.infer<typeof UsageLimitSchema>

/** What admins see. Members see only the limit itself, in `OrganizationUsageSchema`. */
export const UsageLimitStateSchema = z.object({
  limit: UsageLimitSchema.nullable(),
  channels: AlertChannelsSchema,
  /** The latest message about this limit */
  delivery: DeliverySchema.extend({ percent: UsagePercentSchema }).nullable(),
})
export type UsageLimitState = z.infer<typeof UsageLimitStateSchema>

/** The facts of one message about the limit, stored when it happened, so every retry sends the same message */
export const UsageNoticeSchema = z.object({
  event: z.literal('usage'),
  /** A message from the send test button. The numbers are examples. */
  test: z.boolean(),
  organization: z.object({ id: z.string(), name: z.string() }),
  month: MonthSchema,
  percent: UsagePercentSchema,
  usedBytes: z.number(),
  limitBytes: z.number(),
  estimatedBytes: z.number().nullable(),
})
export type UsageNotice = z.infer<typeof UsageNoticeSchema>

/** The body sent to the webhook. `event` tells it apart from `AlertWebhookSchema`. */
export const UsageWebhookSchema = UsageNoticeSchema.extend({
  /** Text ready to read */
  text: z.string(),
  /** Null when the system does not know its own address. See PUBLIC_URL. */
  url: z.string().nullable(),
})
