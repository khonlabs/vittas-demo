import { z } from 'zod'
import { DeploySchema } from './deploy'
import { DeliverySchema, DestinationIdsSchema, DestinationSchema } from './destination'
import { StackFrameSchema } from './trace'

export const AlertMetricSchema = z.enum(['p95', 'errorRate', 'newError', 'down'])
export type AlertMetric = z.infer<typeof AlertMetricSchema>

export const AlertEventSchema = z.enum(['firing', 'recovered'])
export type AlertEvent = z.infer<typeof AlertEventSchema>

/** Length of the period to evaluate, in minutes */
export const ALERT_WINDOWS = [15, 30, 60] as const

/** The condition of a rule */
export const AlertConditionSchema = z.object({
  metric: AlertMetricSchema,
  /** Null means all of them together. An address is not in any, so it is always null for down. */
  environment: z.string().nullable(),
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
  /**
   * Watches every project of the organization on its own, also the ones created later. Otherwise only the project it is created in.
   * With an environment, it watches nothing in the projects that don't have it.
   */
  allProjects: z.boolean(),
  destinations: DestinationIdsSchema.min(1, 'Choose at least one'),
})
  .refine(({ metric, threshold }) => metric !== 'errorRate' || threshold <= 100, {
    path: ['threshold'],
    error: 'The failure rate cannot be above 100%',
  })
  .refine(
    ({ metric, threshold, routeId, environment }) =>
      metric !== 'down' || (threshold === 1 && routeId === null && environment === null),
    { path: ['metric'], error: 'A rule about uptime has no limit, no route and no environment' },
  )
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

/** How one message of a rule went */
export const AlertDeliverySchema = DeliverySchema.extend({
  event: AlertEventSchema,
  /** When it happened, which can be long before it arrives */
  at: z.number(),
})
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
  /** The latest message in this project */
  delivery: AlertDeliverySchema.nullable(),
  /** The latest message before that one with a problem of its own. A newer one that arrived must not hide why. */
  undelivered: AlertDeliverySchema.nullable(),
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

const AlertDeploySchema = DeploySchema.pick({
  id: true,
  service: true,
  environment: true,
  version: true,
  previousVersion: true,
  ts: true,
  message: true,
  author: true,
})
export type AlertDeploy = z.infer<typeof AlertDeploySchema>

const AlertErrorSchema = z.object({
  fingerprint: z.string(),
  title: z.string(),
  type: z.string(),
  message: z.string(),
  service: z.string(),
  version: z.string(),
  environment: z.string(),
  /** Such as POST /orders. Null when it happened outside a request. */
  route: z.string().nullable(),
  /** How often it happened in the period of this message */
  count: z.number(),
  /** Places in the app's code, starting where it failed. Empty when the app sent no stack trace. */
  stack: z.array(StackFrameSchema),
  /** The deploy that probably caused it */
  suspectDeploy: AlertDeploySchema.nullable(),
})
export type AlertError = z.infer<typeof AlertErrorSchema>

const AlertTrafficSchema = z.object({
  /** The value the rule sees, from before it went over the limit until this message */
  series: AlertSeriesSchema,
  requests: z.number(),
  /** Requests that took longer than the limit, or that failed when the rule is about the failure rate */
  affected: z.number(),
  /** The routes with the most affected requests, the worst first */
  routes: z.array(
    z.object({
      id: z.string(),
      /** Such as GET /orders */
      name: z.string(),
      service: z.string(),
      requests: z.number(),
      affected: z.number(),
      /** The same value the rule watches, for this route alone */
      value: z.number(),
    }),
  ),
})
export type AlertTraffic = z.infer<typeof AlertTrafficSchema>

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
  deploys: z.array(AlertDeploySchema),
  /** The most frequent first. All the new ones for newError rules, and the ones behind the failures for errorRate rules. */
  errors: z.array(AlertErrorSchema),
  /** Only for p95 and errorRate rules */
  traffic: AlertTrafficSchema.optional(),
  /** The address this message is about and why it counts as down. Only for down rules. */
  address: z
    .object({
      url: z.string(),
      reason: z.string(),
      /** The latest checks, oldest first */
      checks: z.array(z.object({ ts: z.number(), up: z.boolean() })),
    })
    .optional(),
})
export type AlertNotice = z.infer<typeof AlertNoticeSchema>

/** The body sent to the webhook, with at most 50 errors. Receivers use the `webhook-id` header to drop duplicates. */
export const AlertWebhookSchema = AlertNoticeSchema.extend({
  /** Text ready to read */
  text: z.string(),
  /** Null when the system does not know its own address. See PUBLIC_URL. */
  url: z.string().nullable(),
})
export type AlertWebhook = z.infer<typeof AlertWebhookSchema>
