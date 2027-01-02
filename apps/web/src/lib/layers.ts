import { type Layer, LayerSchema, type LayerTimes, type TimeByLayer } from '@vittas/contracts'
import {
  ClockIcon,
  DatabaseIcon,
  ExternalIcon,
  GuardIcon,
  HandlerIcon,
  type Icon,
  MiddlewareIcon,
  PipeIcon,
  ProviderIcon,
  RequestIcon,
} from '~/icons'

/** The app's own work has a hue. The layers around it are gray, and stripes or dots tell those apart. */
const stripes = (color: string, angle: number) =>
  `repeating-linear-gradient(${angle}deg, ${color} 0 3px, ${faint(color)} 3px 6px)`
const dots = (color: string) =>
  `conic-gradient(from 270deg at 2px 2px, ${color} 90deg, ${faint(color)} 0) 0 0 / 4px 4px`
const faint = (color: string) => `color-mix(in oklab, ${color} 62%, var(--background))`

/** How the time of a layer, or of several, is drawn. */
type LayerLook = {
  /** For marks too small to show a pattern. */
  color: string
  /** A CSS background. */
  fill: string
  Icon: Icon
  hint: string
}

export const LAYERS: Record<Layer, LayerLook> = {
  request: {
    color: 'var(--l-request)',
    fill: 'var(--l-request)',
    Icon: RequestIcon,
    hint: "The framework's own time, outside the other layers",
  },
  job: {
    color: 'var(--l-job)',
    fill: stripes('var(--l-job)', 135),
    Icon: ClockIcon,
    hint: 'The code of a background job, outside the other layers',
  },
  middleware: {
    color: 'var(--l-middleware)',
    fill: 'var(--l-middleware)',
    Icon: MiddlewareIcon,
    hint: 'Middleware, interceptors and onRequest hooks',
  },
  guard: {
    color: 'var(--l-guard)',
    fill: stripes('var(--l-guard)', 45),
    Icon: GuardIcon,
    hint: 'Permission checks before the handler',
  },
  pipe: {
    color: 'var(--l-pipe)',
    fill: dots('var(--l-pipe)'),
    Icon: PipeIcon,
    hint: 'Validates and converts the input',
  },
  handler: {
    color: 'var(--l-handler)',
    fill: 'var(--l-handler)',
    Icon: HandlerIcon,
    hint: 'Controllers, route handlers and processors',
  },
  provider: {
    color: 'var(--l-provider)',
    fill: 'var(--l-provider)',
    Icon: ProviderIcon,
    hint: 'Business code in services and repositories',
  },
  db: { color: 'var(--l-db)', fill: 'var(--l-db)', Icon: DatabaseIcon, hint: 'Database queries' },
  external: {
    color: 'var(--l-external)',
    fill: stripes('var(--l-external)', 45),
    Icon: ExternalIcon,
    hint: 'Calls to other services over the network',
  },
}

export const totalOf = (layers: LayerTimes) => Object.values(layers).reduce((a, b) => a + b, 0)

/** A share of the time of a request, under the name that a view gives it. */
export type Slice = LayerLook & { id: string; label: string; layers: Layer[] }

/** Four parts that make sense without knowing how a framework is built. */
const PARTS: Slice[] = [
  {
    ...LAYERS.request,
    id: 'framework',
    label: 'Framework',
    layers: ['request', 'middleware', 'guard', 'pipe'],
    hint: 'The framework itself, and what runs before your code, such as middleware and permission checks',
  },
  {
    ...LAYERS.handler,
    id: 'code',
    label: 'Your code',
    layers: ['job', 'handler', 'provider'],
    hint: 'Code in your app',
  },
  { ...LAYERS.db, id: 'database', label: 'Database', layers: ['db'] },
  {
    ...LAYERS.external,
    id: 'others',
    label: 'Other services',
    layers: ['external'],
    // With so few parts each can have a hue, and stripes don't work in a chart with thin bars
    color: 'var(--line-5)',
    fill: 'var(--line-5)',
  },
]

const EVERY_LAYER: Slice[] = LayerSchema.options.map((layer) => ({
  ...LAYERS[layer],
  id: layer,
  label: layer,
  layers: [layer],
}))

/** In the order a request passes through them. */
export const slicesFor = (advanced: boolean) => (advanced ? EVERY_LAYER : PARTS)

export const sliceOf = (layer: Layer, advanced: boolean) =>
  slicesFor(advanced).find(({ layers }) => layers.includes(layer))!

export const timeIn = ({ layers }: Slice, times: LayerTimes) =>
  layers.reduce((sum, layer) => sum + (times[layer] ?? 0), 0)

/** The slices that took time. */
export const presentSlices = (times: LayerTimes, advanced: boolean) =>
  slicesFor(advanced).flatMap((slice) => {
    const time = timeIn(slice, times)
    return time > 0 ? { slice, time } : []
  })

/** The time of one request that stands for many, and which one that is. */
export type LayersAt = { speed: keyof TimeByLayer; times: LayerTimes }

/** A typical request, then a slow one when there are enough to tell. */
export const speedsOf = ({ p50, p95 }: TimeByLayer): LayersAt[] => [
  { speed: 'p50', times: p50 },
  ...(p95 ? [{ speed: 'p95' as const, times: p95 }] : []),
]

/** The one that explains a high response time. */
export const slowestOf = (layers: TimeByLayer) => speedsOf(layers).at(-1)!
