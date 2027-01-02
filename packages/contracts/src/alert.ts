import { z } from 'zod'
import { DeploySchema } from './deploy'
import { DeliverySchema, DestinationIdsSchema, DestinationSchema } from './destination'
import { IssueKindSchema, IssueSchema } from './issue'

/** Length of the period to evaluate, in minutes */
export const ALERT_WINDOWS = [15, 30, 60] as const

const WatchedSchema = z.object({
  /** Null means all of them together */
  environment: z.string().nullable(),
  /** Null means every route */
  routeId: z.string().nullable(),
})

/** An issue begins once, and once more when it comes back after it was resolved. So a rule about it has no limit and never recovers. */
export const IssueConditionSchema = WatchedSchema.extend({
  metric: z.literal('newIssue'),
  kinds: z.array(IssueKindSchema).min(1, 'Choose at least one'),
})
export type IssueCondition = z.infer<typeof IssueConditionSchema>

const LimitSchema = z.number({ error: 'Enter the limit as a number' }).positive('The limit must be above 0')
const MeasuredSchema = WatchedSchema.extend({ windowMinutes: z.literal(ALERT_WINDOWS) })

/** The share of requests that failed in percent, or the time in ms that 95% of them stay below */
export const TrafficConditionSchema = z.discriminatedUnion('metric', [
  MeasuredSchema.extend({
    metric: z.literal('errorRate'),
    threshold: LimitSchema.max(100, 'The failure rate cannot be above 100%'),
  }),
  MeasuredSchema.extend({ metric: z.literal('p95'), threshold: LimitSchema }),
])
export type TrafficCondition = z.infer<typeof TrafficConditionSchema>

/** What goes up and comes down again. An address is down or not, and is in no environment. */
export const LevelConditionSchema = z.discriminatedUnion('metric', [
  TrafficConditionSchema,
  z.object({ metric: z.literal('down') }),
])
export type LevelCondition = z.infer<typeof LevelConditionSchema>

/** The condition of a rule */
export const AlertConditionSchema = z.discriminatedUnion('metric', [
  IssueConditionSchema,
  LevelConditionSchema,
])
export type AlertCondition = z.infer<typeof AlertConditionSchema>
export type AlertMetric = AlertCondition['metric']

/** A rule belongs to the organization, so everyone in it sees the same rules */
export const AlertInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(3, 'The name needs at least 3 characters')
      .max(60, 'The name is longer than 60 characters'),
    condition: AlertConditionSchema,
    /**
     * Watches every project of the organization on its own, also the ones created later. Otherwise only the project it is created in.
     * With an environment, it watches nothing in the projects that don't have it.
     */
    allProjects: z.boolean(),
    destinations: DestinationIdsSchema.min(1, 'Choose at least one'),
  })
  .refine(
    ({ allProjects, condition }) => !allProjects || condition.metric === 'down' || condition.routeId === null,
    {
      path: ['condition', 'routeId'],
      error: 'A route belongs to one project, so a rule for all projects watches all routes',
    },
  )
export type AlertInput = z.infer<typeof AlertInputSchema>

/** What a rule about a level sees at one moment */
export const AlertReadingSchema = z.object({
  /** ms for p95, percent for errorRate, how many addresses are down for down */
  value: z.number(),
  /** `unsure` is above the limit, but with so few requests that it can be chance */
  verdict: z.enum(['above', 'unsure', 'below']),
  /** The requests in the window, and how many of them failed or took longer than the limit. Not for down. */
  counted: z.object({ requests: z.number(), affected: z.number() }).optional(),
})
export type AlertReading = z.infer<typeof AlertReadingSchema>

export const AlertIncidentSchema = z.object({
  /** When the rule started alerting */
  start: z.number(),
  end: z.number().nullable(),
  peak: z.number(),
})
export type AlertIncident = z.infer<typeof AlertIncidentSchema>

const AlertSeriesSchema = z.array(z.object({ ts: z.number(), value: z.number().nullable() }))

/** An issue that a rule told about */
export const ToldIssueSchema = IssueSchema.pick({
  id: true,
  kind: true,
  fingerprint: true,
  title: true,
}).extend({
  /** When it was first seen, came back, or began to do harm */
  at: z.number(),
})
export type ToldIssue = z.infer<typeof ToldIssueSchema>

/** What a rule saw in the last 24 hours */
const AlertPastSchema = z.object({
  /**
   * p95 and errorRate are what the rule sees at `ts`, and down is how many addresses were down.
   * newIssue is how many were found in the hour that starts at `ts`.
   */
  series: AlertSeriesSchema,
  /** What a level is now. Null without any request in the window, or any address that was checked lately. */
  current: AlertReadingSchema.nullable(),
  /** When the level was above the limit, newest first */
  incidents: z.array(AlertIncidentSchema),
  /** For newIssue, newest first */
  issues: z.array(ToldIssueSchema),
})
export type AlertPast = z.infer<typeof AlertPastSchema>

export const AlertEventSchema = z.enum(['firing', 'recovered', 'newIssues'])
export type AlertEvent = z.infer<typeof AlertEventSchema>

/** How one message of a rule went */
export const AlertDeliverySchema = DeliverySchema.extend({
  event: AlertEventSchema,
  /** When it happened, which can be long before it arrives */
  at: z.number(),
})
export type AlertDelivery = z.infer<typeof AlertDeliverySchema>

/** A rule, with how it does in one project */
export const AlertRuleSchema = AlertPastSchema.extend({
  id: z.string(),
  name: z.string(),
  condition: AlertConditionSchema,
  allProjects: z.boolean(),
  destinations: z.array(DestinationSchema),
  enabled: z.boolean(),
  /** When it really went off, newest first. Each address that was down has its own, and `address` is null for every other metric. */
  incidents: z.array(AlertIncidentSchema.extend({ address: z.string().nullable() })),
  /** Whether there is an incident now */
  firing: z.boolean(),
  /** The latest message in this project */
  delivery: AlertDeliverySchema.nullable(),
  /** The latest message before that one with a problem of its own. A newer one that arrived must not hide why. */
  undelivered: AlertDeliverySchema.nullable(),
})
export type AlertRule = z.infer<typeof AlertRuleSchema>

/** What a rule would have alerted about */
export const AlertPreviewSchema = AlertPastSchema.extend({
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
  service: z.string(),
  version: z.string(),
  environment: z.string(),
  /** Such as POST /orders. Null when it happened outside a request. */
  route: z.string().nullable(),
  /** How often it happened in the period of this message */
  count: z.number(),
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

const AlertIssueSchema = IssueSchema.pick({
  id: true,
  kind: true,
  fingerprint: true,
  title: true,
  service: true,
  environment: true,
  impact: true,
  evidence: true,
  firstSeen: true,
  reopenedAt: true,
  worsenedAt: true,
}).extend({
  /** Such as POST /orders. Null when it happened outside a request. */
  route: z.string().nullable(),
  /** How often the error happened in the 24 hours before the message. Null for what is not an error. */
  times: z.number().nullable(),
  /** The deploy that probably caused it */
  suspectDeploy: AlertDeploySchema.nullable(),
})
export type AlertIssue = z.infer<typeof AlertIssueSchema>

const AboutSchema = z.object({
  /** A message from the send test button. The numbers are examples. */
  test: z.boolean().default(false),
  project: z.object({ slug: z.string(), name: z.string() }),
})
const ToldRuleSchema = z.object({
  name: z.string(),
  /** Such as GET /orders, or null when watching every route */
  route: z.string().nullable(),
})

/** Something went above its limit, or is back to normal */
const LevelNoticeSchema = AboutSchema.extend({
  event: AlertEventSchema.extract(['firing', 'recovered']),
  rule: ToldRuleSchema.extend({ condition: LevelConditionSchema }),
  incident: AlertIncidentSchema,
  /** Deploys shortly before the value went over the limit */
  deploys: z.array(AlertDeploySchema),
  /** The ones behind a failure rate, the most frequent first */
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
export type LevelNotice = z.infer<typeof LevelNoticeSchema>

/** Every new issue since the last message of the rule */
const IssuesNoticeSchema = AboutSchema.extend({
  event: AlertEventSchema.extract(['newIssues']),
  rule: ToldRuleSchema.extend({ condition: IssueConditionSchema }),
  /** How many there are. `issues` has the first 50, because many receivers refuse a large body. */
  total: z.number(),
  /** Failing requests first, then what is only slower */
  issues: z.array(AlertIssueSchema),
})
export type IssuesNotice = z.infer<typeof IssuesNoticeSchema>

/** The facts of one message, stored when it happened, so every retry sends the same */
export const AlertNoticeSchema = z.discriminatedUnion('event', [LevelNoticeSchema, IssuesNoticeSchema])
export type AlertNotice = z.infer<typeof AlertNoticeSchema>

const WEBHOOK = {
  /** Text ready to read */
  text: z.string(),
  /** Null when the system does not know its own address. See PUBLIC_URL. */
  url: z.string().nullable(),
}

/** The body sent to the webhook. Receivers use the `webhook-id` header to drop duplicates. */
export const AlertWebhookSchema = z.discriminatedUnion('event', [
  LevelNoticeSchema.extend(WEBHOOK),
  IssuesNoticeSchema.extend(WEBHOOK),
])
export type AlertWebhook = z.infer<typeof AlertWebhookSchema>
