import { around, rngFrom } from './random'
import { HOUR, processAt, type Scenario, SCENARIO_START } from './scenario'

const MINUTE = HOUR / 60

/** A new process compiles its code and fills its caches as it is called, so the first call takes four times as long */
const WARM_UP = 3
/** A machine is a little faster or slower for minutes at a time */
const PERIOD = 10 * MINUTE
const SWING = 0.1
/** Now and then another program takes a part of it, such as a backup */
const BUSY_EVERY = 6 * HOUR
const BUSY_CHANCE = 0.3

/**
 * Why a real system is slower at one moment than at another, although nobody changed its code. Detection has to live with that.
 * It has random numbers of its own, so a scenario has the same requests with and without it.
 */
export function createConditions(scenario: Scenario, seed: number) {
  const services = Object.keys(scenario.services)
  const randomFor = (service: string, period: number) =>
    rngFrom(seed * 31 + services.indexOf(service) * 100_003 + period * 7)
  const calls = new Map<string, number>()

  function warmUp(service: string, route: string, ts: number) {
    const { startedAt } = processAt(scenario, service, ts)
    if (startedAt === SCENARIO_START) return 1
    const key = [service, route, startedAt].join('\n')
    const call = (calls.get(key) ?? 0) + 1
    calls.set(key, call)
    return 1 + WARM_UP / Math.sqrt(call)
  }

  function busy(service: string, ts: number) {
    const shift = Math.floor(ts / BUSY_EVERY)
    const r = randomFor(service, shift)
    if (r() >= BUSY_CHANCE) return 1
    const from = shift * BUSY_EVERY + r() * (BUSY_EVERY - HOUR)
    const lasting = (5 + r() * 25) * MINUTE
    return ts >= from && ts < from + lasting ? 1.5 + r() / 2 : 1
  }

  return {
    /** How many times as long a service takes for a request to this route as in the scenario */
    slownessOf: (service: string, route: string, ts: number) =>
      warmUp(service, route, ts) *
      busy(service, ts) *
      around(randomFor(service, Math.floor(ts / PERIOD)), 1, SWING),
  }
}
