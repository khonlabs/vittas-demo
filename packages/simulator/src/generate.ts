import { createConditions } from './conditions'
import type { Rng } from './random'
import { hex, rngFrom } from './random'
import { HOUR, type Node, type RouteDef, type Scenario } from './scenario'

export type SimSpan = {
  id: string
  parentId: string | null
  node: Node
  /** Time inside the scenario */
  start: number
  duration: number
  failed: boolean
}
export type SimTrace = { id: string; route: RouteDef; status: number; spans: SimSpan[] }

const hasError = (node: Node): boolean => !!node.error || node.children.some(hasError)
const durationOf = (node: Node): number =>
  node.self + node.children.reduce((sum, child) => sum + durationOf(child), 0)

/** Takes longer by what each service needs right now. What another company does in the meantime is not up to us. */
const slowedBy = (node: Node, slownessOf: (service: string) => number): Node => ({
  ...node,
  self: node.layer === 'external' ? node.self : node.self * slownessOf(node.service),
  children: node.children.map((child) => slowedBy(child, slownessOf)),
})

function flatten(root: Node, r: Rng, ts: number): SimSpan[] {
  const spans: SimSpan[] = []
  const visit = (node: Node, parentId: string | null, start: number) => {
    const id = hex(r, 16)
    spans.push({ id, parentId, node, start, duration: durationOf(node), failed: hasError(node) })
    // Most of a step's own time comes before it calls the next step
    let cursor = start + node.self * (node.children.length ? 0.6 : 1)
    for (const child of node.children) {
      visit(child, id, cursor)
      cursor += durationOf(child)
    }
  }
  visit(root, null, ts)
  return spans
}

/** Busy during the day, quiet at 3 am. From 0 to 1. */
export const load = (ts: number) => {
  const hour = ((ts + 7 * HOUR) % (24 * HOUR)) / HOUR
  return 0.62 - 0.38 * Math.cos(((hour - 3) / 24) * 2 * Math.PI)
}

/** The same seed always gives the same data, so tests can be repeated */
export function createGenerator(scenario: Scenario, seed = scenario.seed) {
  const r = rngFrom(seed)
  // All seeds are places on one long circle of random numbers, so two generators can come to the same ones
  const ownIds = (seed >>> 0).toString(16).padStart(8, '0')
  const conditions = createConditions(scenario, seed)
  const weights = scenario.routes.reduce((sum, route) => sum + route.weight, 0)
  const pickRoute = () => {
    let remaining = r() * weights
    for (const route of scenario.routes) {
      remaining -= route.weight
      if (remaining < 0) return route
    }
    return scenario.routes[0]!
  }
  return {
    /** When requests arrive in a period, oldest first */
    times(from: number, to: number, count: number) {
      const times: number[] = []
      while (times.length < count) {
        const ts = from + r() * (to - from)
        if (r() < load(ts)) times.push(ts)
      }
      return times.sort((a, b) => a - b)
    },
    trace(ts: number): SimTrace {
      const route = pickRoute()
      const { root, status } = route.build({
        r,
        ts,
        label: route.method === 'JOB' ? route.path : `${route.method} ${route.path}`,
        after: (deployId) =>
          ts >= (scenario.deploys.find((d) => d.id === deployId)?.ts ?? Number.POSITIVE_INFINITY),
      })
      const slowness = new Map(
        route.via.map((service) => [service, conditions.slownessOf(service, route.id, ts)]),
      )
      const slowed = slowedBy(root, (service) => slowness.get(service) ?? 1)
      return { id: ownIds + hex(r, 32).slice(8), route, status, spans: flatten(slowed, r, ts) }
    },
  }
}
export type Generator = ReturnType<typeof createGenerator>
