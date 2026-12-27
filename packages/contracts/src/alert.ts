import { z } from 'zod'
import { DeploySchema } from './deploy'
import { DeliverySchema, DestinationIdsSchema, DestinationSchema } from './destination'

export const AlertMetricSchema = z.enum(['p95', 'errorRate', 'newError', 'down'])
export type AlertMetric = z.infer<typeof AlertMetricSchema>

export const AlertEventSchema = z.enum(['firing', 'recovered'])
export type AlertEvent = z.infer<typeof AlertEventSchema>

/** Length of the period to evaluate, in minutes */
export const ALERT_WINDOWS = [15, 30, 60] as const

/** The condition of a rule */
export const AlertConditionSchema = z.object({
  metric: AlertMetricSchema,
  /** Null means every route */
  routeId: z.string().nullable(),
  /** ms for p95, percent for errorRate, a number of errors for newError. Always 1 for down, because every address alerts on its own. */
  threshold: z.number({ error: 'Enter the limit as a number' }).positive('The limit must be above 0'),
  windowMinutes: z.literal(ALERT_WINDOWS),
})
export type AlertCondition = z.infer<typeof AlertConditionSchema>

/** A rule belongs to the organization, so everyone in it sees the same rules */
export const AlertInputSchema = AlertConditionSchema.extend({
  name: z
    .string()
    .trim()
    .min(3, 'The name needs at least 3 characters')
    .max(60, 'The name is longer than 60 characters'),
  /** Watches every project of the organization on its own, also the ones created later. Otherwise only the project it is created in. */
  allProjects: z.boolean(),
  destinations: DestinationIdsSchema.min(1, 'Choose at least one'),
})
  .refine(({ metric, threshold }) => metric !== 'errorRate' || threshold <= 100, {
    path: ['threshold'],
    error: 'The failure rate cannot be above 100%',
  })
  .refine(({ metric, threshold, routeId }) => metric !== 'down' || (threshold === 1 && routeId === null), {
    path: ['metric'],
    error: 'A rule about uptime has no limit and no route',
  })
  .refine(({ allProjects, routeId }) => !allProjects || routeId === null, {
    path: ['routeId'],
    error: 'A route belongs to one project, so a rule for all projects watches all routes',
  })
export type AlertInput = z.infer<typeof AlertInputSchema>

export const AlertIncidentSchema = z.object({
  /** When the rule started alerting */
  start: z.number(),
  end: z.number().nullable(),
  peak: z.number(),
})
export type AlertIncident = z.infer<typeof AlertIncidentSchema>

/** The latest message of the rule in one project */
export const AlertDeliverySchema = DeliverySchema.extend({ event: AlertEventSchema })
export type AlertDelivery = z.infer<typeof AlertDeliverySchema>

/**
 * Values over the last 24 hours, for the chart.
 * p95 and errorRate are what the rule sees at `ts`. newError is the count in the period that starts at `ts` and lasts windowMinutes.
 * down is how many addresses were down at `ts`.
 */
const AlertSeriesSchema = z.array(z.object({ ts: z.number(), value: z.number().nullable() }))

/** A rule, with how it does in one project */
export const AlertRuleSchema = AlertConditionSchema.extend({
  id: z.string(),
  name: z.string(),
  allProjects: z.boolean(),
  destinations: z.array(DestinationSchema),
  enabled: z.boolean(),
  /** The latest value. Null means too few requests to evaluate, or no address that was checked. */
  current: z.number().nullable(),
  firing: z.boolean(),
  /** Incidents that really alerted in the last 24 hours, newest first */
  incidents: z.array(AlertIncidentSchema),
  series: AlertSeriesSchema,
  delivery: AlertDeliverySchema.nullable(),
})
export type AlertRule = z.infer<typeof AlertRuleSchema>

export const AlertPreviewSchema = AlertRuleSchema.pick({
  current: true,
  firing: true,
  incidents: true,
  series: true,
}).extend({
  /** The condition used to evaluate this set */
  condition: AlertConditionSchema,
})
export type AlertPreview = z.infer<typeof AlertPreviewSchema>

/** The facts of one alert, stored when it happened, so every retry sends the same message */
export const AlertNoticeSchema = z.object({
  event: AlertEventSchema,
  /** A message from the send test button. The numbers are examples. */
  test: z.boolean().default(false),
  project: z.object({ slug: z.string(), name: z.string() }),
  rule: AlertConditionSchema.extend({
    name: z.string(),
    /** Such as GET /orders, or null when watching every route */
    route: z.string().nullable(),
  }),
  incident: AlertIncidentSchema,
  /** Deploys shortly before the value went over the limit */
  deploys: z.array(DeploySchema.pick({ service: true, version: true, ts: true })),
  /** The new errors this message is about. Only for newError rules. */
  errors: z.array(z.object({ title: z.string(), fingerprint: z.string() })),
  /** The address this message is about and why it counts as down. Only for down rules. */
  address: z.object({ url: z.string(), reason: z.string() }).optional(),
})
export type AlertNotice = z.infer<typeof AlertNoticeSchema>

/** The body sent to the webhook. Receivers use the `webhook-id` header to drop duplicates. */
export const AlertWebhookSchema = AlertNoticeSchema.extend({
  /** Text ready to read */
  text: z.string(),
  /** Null when the system does not know its own address. See PUBLIC_URL. */
  url: z.string().nullable(),
})
export type AlertWebhook = z.infer<typeof AlertWebhookSchema>
