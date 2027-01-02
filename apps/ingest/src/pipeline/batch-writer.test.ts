import { afterEach, expect, setSystemTime, test } from 'bun:test'
import type { ClickHouse, TelemetryRows } from '@vittas/clickhouse'
import { createLogger } from '@vittas/runtime'
import { BatchWriter } from './batch-writer'
import { HeldBytes } from './held-bytes'

const rowsOf = (id: string) =>
  ({ requests: [{ trace_id: id }], spans: [{ trace_id: id }] }) as unknown as Partial<TelemetryRows>

type Outcome = 'ok' | 'down' | 'answer-lost'

/** A database that remembers tokens like ClickHouse and fails as told on each write */
function setup(outcomeOf: (write: number) => Outcome = () => 'ok') {
  const writes: { table: string; lines: string[] }[] = []
  const stored = new Map<string, string[]>()
  let attempts = 0
  const insertLines: ClickHouse['insertLines'] = async (table, lines, options) => {
    if (lines.length === 0) return
    const outcome = outcomeOf(attempts++)
    if (outcome !== 'down') stored.set(`${table}:${options?.token}`, lines)
    if (outcome !== 'ok') throw new TypeError('Cannot connect')
    writes.push({ table, lines })
  }
  const logs: string[] = []
  const log = (message: string) => void logs.push(message)
  const held = new HeldBytes(1024 ** 3)
  const logger = { ...createLogger('test'), info: log, warn: log, error: log }
  const writer = new BatchWriter({ insertLines }, logger, held)
  const count = (table: string) =>
    [...stored].filter(([key]) => key.startsWith(table)).reduce((sum, [, lines]) => sum + lines.length, 0)
  return { writer, writes, count, logs, held }
}

afterEach(() => {
  setSystemTime()
})

test('after the database stops and comes back, data is complete without duplicates, even when a write worked but its answer was lost', async () => {
  const outcomes: Outcome[] = ['answer-lost', 'down']
  const { writer, count, logs, held } = setup((write) => outcomes[write] ?? 'ok')
  writer.add('p', rowsOf('a'))
  const writing = writer.flush()
  writer.add('p', rowsOf('b'))
  expect(held.total).toBeGreaterThan(0)
  await writing
  expect([count('requests'), count('spans'), held.total]).toEqual([2, 2, 0])
  expect(logs).toHaveLength(2)
})

test('a request always appears in the list after its details, also when they are too large for one write', async () => {
  const { writer, writes, count } = setup()
  const name = 'x'.repeat(1_000_000)
  const spans = Array.from({ length: 40 }, () => ({ name })) as TelemetryRows['spans']
  writer.add('p', { ...rowsOf('a'), spans })
  await writer.flush()
  const sizes = writes.map(({ lines }) => lines.join('').length)
  expect(count('spans')).toBe(40)
  expect(Math.max(...sizes)).toBeLessThan(10_000_000)
  expect(writes.findIndex(({ table }) => table === 'requests')).toBe(writes.length - 1)
})

test('a write that keeps failing says so every minute, so whoever looks at the log sees why nothing arrives', async () => {
  const start = Date.now()
  const { writer, logs } = setup((write) => {
    setSystemTime(start + write * 30_000)
    return write < 3 ? 'down' : 'ok'
  })
  writer.add('p', { requests: rowsOf('a').requests! })
  await writer.flush()
  expect(logs).toEqual([
    'Cannot write to ClickHouse, retrying until it works',
    'Cannot write to ClickHouse, retrying until it works',
    'Writing to ClickHouse works again',
  ])
})

test('stopping the process while the database is down stops waiting on time and says what was lost', async () => {
  const { writer, logs, held } = setup(() => 'down')
  writer.add('p', rowsOf('a'))
  await writer.close(50)
  expect(held.total).toBe(0)
  expect(logs.at(-1)).toContain('lost')
})
