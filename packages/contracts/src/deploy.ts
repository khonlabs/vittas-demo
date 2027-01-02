import { z } from 'zod'
import { LayerSchema, LayerTimesSchema, TextSchema } from './common'

export const DeploySourceSchema = z.enum(['detected', 'reported'])

export const DeploySchema = z.object({
  id: z.string(),
  service: z.string(),
  environment: z.string(),
  version: z.string(),
  previousVersion: z.string().nullable(),
  ts: z.number(),
  /** detected means the system saw the new version by itself, so there is no commit information */
  source: DeploySourceSchema,
  commit: z.string().nullable(),
  message: z.string().nullable(),
  author: z.string().nullable(),
  filesChanged: z.array(z.string()),
})
export type Deploy = z.infer<typeof DeploySchema>

/** Body of `POST /v1/deploys`, called by CI with the project's API key */
export const ReportDeployInputSchema = z.object({
  service: TextSchema.min(1).max(200),
  version: TextSchema.min(1).max(200),
  /** Only needed for a service that runs in several */
  environment: TextSchema.min(1).max(100).optional(),
  commit: TextSchema.max(64).optional(),
  message: TextSchema.max(1000).optional(),
  author: TextSchema.max(200).optional(),
  filesChanged: z.array(TextSchema.max(500)).max(500).default([]),
  deployedAt: z.iso.datetime({ offset: true }).optional(),
})
export type ReportDeployInput = z.infer<typeof ReportDeployInputSchema>

const RouteSideSchema = z.object({
  count: z.number(),
  /** p95 and time per layer come from successful requests, so failed ones do not make a route look faster or slower */
  p95: z.number(),
  errorRate: z.number(),
  /** Of a typical request */
  layers: LayerTimesSchema,
})
export type RouteSide = z.infer<typeof RouteSideSchema>

export const RouteCompareSchema = z.object({
  routeId: z.string(),
  method: z.string(),
  path: z.string(),
  before: RouteSideSchema,
  after: RouteSideSchema,
  /** unsure means that there are too few requests, or that their speed goes up and down too much, to conclude anything */
  verdict: z.enum(['slower', 'faster', 'errors', 'same', 'unsure']),
  /** The layer whose time in a typical request changed the most */
  topLayer: LayerSchema,
  topLayerDelta: z.number(),
})
export type RouteCompare = z.infer<typeof RouteCompareSchema>

export const DeployDetailSchema = z.object({
  deploy: DeploySchema,
  windowMinutes: z.number(),
  /** Shorter than windowMinutes right after a deploy */
  afterMinutes: z.number(),
  /** What got worse comes first, then the busiest ones */
  routes: z.array(RouteCompareSchema),
  /** How many more routes there are */
  hidden: z.number(),
  newErrors: z.array(
    z.object({
      fingerprint: z.string(),
      type: z.string(),
      message: z.string(),
      /** Count in the last 24 hours */
      count: z.number(),
    }),
  ),
})
export type DeployDetail = z.infer<typeof DeployDetailSchema>

/** The latest deploys, each with what it changed. Comparing reads a lot, so there are never many. */
export const ComparedDeploysSchema = z.object({
  /** How many there were in this period, more than the ones that are here when it was a busy one */
  total: z.number(),
  days: z.number(),
  deploys: z.array(DeployDetailSchema),
})
export type ComparedDeploys = z.infer<typeof ComparedDeploysSchema>

/** A route that a deploy made worse and that still is, with an example trace to open */
export const InsightSchema = z.object({
  deploy: DeploySchema,
  /** The version that runs now, compared with the time before the deploy */
  route: RouteCompareSchema,
  /** The first and the last request that `route.after` is about. An issue has the numbers of when it began, which are others. */
  measured: z.object({ from: z.number(), to: z.number() }),
  /** Null when sampling kept no trace of that period */
  sampleTraceId: z.string().nullable(),
})
export type Insight = z.infer<typeof InsightSchema>
