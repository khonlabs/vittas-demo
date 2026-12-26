import { type Layer, LayerSchema, type LayerTimes } from '@vitthas/contracts'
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
    hint: "The job runner's own time, outside the other layers",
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

/** The layers that took time, in the order a request passes through them. */
export const presentLayers = (layers: LayerTimes) =>
  LayerSchema.options.flatMap((layer) => {
    const time = layers[layer] ?? 0
    return time > 0 ? { layer, time } : []
  })
