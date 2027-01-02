import { expect, test } from 'bun:test'
import { startsOf } from './timeline'

const step = (id: string, parentId: string, startMs: number, durationMs: number, kind = 'internal') => ({
  id,
  parentId,
  kind,
  startMs,
  durationMs,
})
const placed = (...steps: ReturnType<typeof step>[]) => Object.fromEntries(startsOf(steps))

/** A gateway that calls orders for 80 ms, with the clock of orders that much ahead */
const call = (ahead: number) =>
  placed(
    step('query', 'orders', 1_025 + ahead, 30, 'client'),
    step('orders', 'call', 1_020 + ahead, 60, 'server'),
    step('call', 'gateway', 1_010, 80, 'client'),
    step('gateway', '', 1_000, 100, 'server'),
  )

test('a called service is where its clock says, as long as that is during the call', () => {
  expect(call(0)).toEqual({ gateway: 0, call: 10, orders: 20, query: 25 })
  expect(call(5)).toEqual({ gateway: 0, call: 10, orders: 25, query: 30 })
})

test('a called service with a clock that is seconds apart is in the middle of the call, with all of its steps', () => {
  const inTheMiddle = { gateway: 0, call: 10, orders: 20, query: 25 }
  expect(call(4_000)).toEqual(inTheMiddle)
  expect(call(-4_000)).toEqual(inTheMiddle)
})

test('a job can start long after the request that queued it, but never before', () => {
  const queued = (startMs: number) =>
    placed(
      step('request', '', 1_000, 20, 'server'),
      step('add', 'request', 1_005, 10, 'producer'),
      step('job', 'add', startMs, 500, 'consumer'),
    ).job
  expect(queued(60_000)).toBe(59_000)
  expect(queued(900)).toBe(15)
})

test('steps that are the parent of each other, which is broken data, keep their own times', () => {
  expect(placed(step('a', 'b', 1_000, 1), step('b', 'a', 1_005, 1))).toEqual({ a: 0, b: 5 })
})
