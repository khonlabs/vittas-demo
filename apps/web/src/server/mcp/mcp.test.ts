import { describe, expect, test } from 'bun:test'
import type { Log, Span } from '@vittas/contracts'
import { mcpAddress } from './address'
import { MAX_ANSWER, toText } from './answer'
import { linesOf, shortLogOf } from './log-lines'
import { outlineOf } from './outline'
import { PeriodSchema } from './period'

describe('the address that assistants connect to', () => {
  test('is under PUBLIC_URL, or on this machine without it', () => {
    expect(mcpAddress({ publicUrl: 'https://vittas.example.com', port: 3000 })).toBe(
      'https://vittas.example.com/mcp',
    )
    expect(mcpAddress({ port: 4319 })).toBe('http://localhost:4319/mcp')
  })

  test('is missing when other machines would reach it without HTTPS', () => {
    expect(mcpAddress({ publicUrl: 'http://192.168.1.20:4319', port: 4319 })).toBeUndefined()
  })
})

describe('what a model reads', () => {
  test('has dates it can read, short numbers and no empty fields', () => {
    const text = toText({
      firstSeen: 0,
      worsenedAt: 0,
      downSince: 0,
      start: 1200,
      p95: 12.345678,
      status: null,
      error: '',
    })
    expect(JSON.parse(text)).toEqual({
      firstSeen: '1970-01-01T00:00:00.000Z',
      worsenedAt: '1970-01-01T00:00:00.000Z',
      downSince: '1970-01-01T00:00:00.000Z',
      start: 1200,
      p95: 12.35,
      error: '',
    })
  })

  test('says how much of a very long text is left out', () => {
    expect(JSON.parse(toText({ query: 'x'.repeat(2_500) })).query).toEndWith('x… (500 more characters)')
  })
})

describe('an answer that is too long', () => {
  const rows = (count: number, length: number) =>
    Array.from({ length: count }, (_, index) => ({ index, text: 'x'.repeat(length) }))

  test('has shorter texts when that is enough, so that no row is missing', () => {
    const text = toText({ total: 50, items: rows(50, 1_500) })
    expect(text.length).toBeLessThanOrEqual(MAX_ANSWER)
    const { items, leftOut } = JSON.parse(text)
    expect(items).toHaveLength(50)
    expect(items[0].text).toEndWith('x… (1000 more characters)')
    expect(leftOut).toBeUndefined()
  })

  test('otherwise loses the end of its longest list and says how many rows are missing', () => {
    const text = toText({
      total: 400,
      url: 'https://vittas.example.com',
      few: rows(5, 100),
      items: rows(400, 400),
    })
    expect(text.length).toBeLessThanOrEqual(MAX_ANSWER)
    const { total, url, few, items, leftOut, hint } = JSON.parse(text)
    expect({ total, url, few: few.length }).toEqual({ total: 400, url: 'https://vittas.example.com', few: 5 })
    expect(items.length).toBeGreaterThan(80)
    expect(items[0].index).toBe(0)
    expect(leftOut).toEqual({ items: 400 - items.length })
    expect(hint).toContain('limit')
  })

  test('has no next page when rows are missing, which would be skipped without a word', () => {
    const page = { total: 900, next: 'after_1_a_1' }
    expect(JSON.parse(toText({ ...page, items: rows(5, 400) })).next).toBe('after_1_a_1')
    expect(JSON.parse(toText({ ...page, items: rows(400, 400) }))).not.toHaveProperty('next')
  })

  test('is cut inside of its only row too', () => {
    const attributes = Object.fromEntries(rows(128, 2_000).map(({ index, text }) => [`key${index}`, text]))
    const text = toText({ deploys: [{ attributes, files: rows(900, 90) }] })
    expect(text.length).toBeLessThanOrEqual(MAX_ANSWER)
    expect(Object.keys(JSON.parse(text).leftOut)).toEqual(['deploys.0.files'])
  })
})

const log = (message: string, overrides: Partial<Log> = {}): Log => ({
  ts: 0,
  level: 'info',
  service: 'shop',
  version: '1.0.0',
  environment: 'production',
  logger: '',
  message,
  traceId: null,
  spanId: null,
  attributes: {},
  ...overrides,
})

describe('the log that a model reads', () => {
  test('has the place where an error happened instead of its stack trace', () => {
    const stack = [
      'Error: No connection',
      '    at connect (/srv/node_modules/pg/lib/client.js:132:73)',
      '    at findOrders (/srv/src/orders.ts:42:11)',
    ]
    const attributes = {
      'exception.type': 'Error',
      'exception.message': 'No connection',
      'exception.stacktrace': stack.join('\n'),
      attempt: '3',
    }
    const [line] = linesOf([log('Could not read orders: No connection', { attributes })])
    expect(line).toMatchObject({
      error: { type: 'Error', at: 'findOrders (src/orders.ts:42)' },
      attributes: { attempt: '3' },
    })
    expect(JSON.stringify(line)).not.toContain('node_modules')
    expect(JSON.stringify(line).match(/No connection/g)).toHaveLength(1)
  })

  test('has the same line in a row once, with how many times, but not one that says something else', () => {
    const lines = linesOf([
      log('Retrying', { ts: 5, traceId: 'a' }),
      log('Retrying', { ts: 4, traceId: 'b' }),
      log('Retrying', { ts: 3, attributes: { attempt: '2' } }),
      log('Connected', { ts: 2 }),
      log('Retrying', { ts: 1 }),
    ])
    expect(lines.map(({ message, times, ts }) => [message, times, ts])).toEqual([
      ['Retrying', 2, 5],
      ['Retrying', 1, 3],
      ['Connected', 1, 2],
      ['Retrying', 1, 1],
    ])
  })

  test('of a request that writes a lot keeps the serious lines and the last ones, in order', () => {
    const logs = Array.from({ length: 400 }, (_, ts) =>
      log(`Step ${ts} ${'x'.repeat(100)}`, { ts, level: ts === 7 ? 'error' : 'info' }),
    )
    const times = shortLogOf(logs).map(({ ts }) => ts)
    expect(times.length).toBeLessThan(100)
    expect(times[0]).toBe(7)
    expect(times.slice(1)).toEqual(Array.from({ length: times.length - 1 }, (_, i) => 401 - times.length + i))
  })
})

describe('the period an assistant asks about', () => {
  test('ends now, or is two dates', () => {
    expect(PeriodSchema.parse('7d')).toBe('7d')
    const from = Date.UTC(2026, 11, 26, 14)
    expect(PeriodSchema.parse('2026-12-26T14:00Z/2026-12-26T15:30Z')).toBe(`${from}-${from + 90 * 60_000}`)
  })

  test('that makes no sense is answered with the ones that do', () => {
    for (const wrong of ['3d', 'yesterday/today', '2026-12-26T14:00Z', '2026-12-26T14:00Z/2026-12-26T13:00Z'])
      expect(PeriodSchema.safeParse(wrong).error?.message).toContain('between a minute and a year')
  })
})

const span = (id: string, parentId: string | null, overrides: Partial<Span> = {}): Span => ({
  id,
  parentId,
  layer: 'provider',
  service: 'api',
  framework: 'nestjs',
  name: id,
  native: '',
  queued: false,
  start: 0,
  duration: 1,
  self: 1,
  failed: false,
  error: null,
  attributes: {},
  ...overrides,
})

const query = (id: string, overrides: Partial<Span> = {}) =>
  span(id, 'root', { layer: 'db', attributes: { 'db.query.text': 'SELECT 1' }, ...overrides })

describe('the outline of a trace', () => {
  test('lists every step under the one that called it', () => {
    const { steps } = outlineOf([span('root', null), span('b', 'root'), span('c', 'b'), span('d', 'root')])
    expect(steps.map(({ name, depth }) => [name, depth])).toEqual([
      ['root', 0],
      ['b', 1],
      ['c', 2],
      ['d', 1],
    ])
  })

  test('shows a repeated query once, but never hides the one that failed', () => {
    const { steps } = outlineOf([span('root', null), query('1'), query('2'), query('3', { failed: true })])
    expect(steps.slice(1)).toEqual([
      expect.objectContaining({ name: '1', times: 2, duration: 2, self: 2 }),
      expect.objectContaining({ name: '3', failed: true }),
    ])
  })

  test('shows that a query worked when the app tried it again after it failed', () => {
    const { steps } = outlineOf([span('root', null), query('1', { failed: true }), query('2'), query('3')])
    expect(steps.slice(1)).toEqual([
      expect.objectContaining({ name: '1', failed: true, duration: 1 }),
      expect.objectContaining({ name: '2', times: 2 }),
    ])
    expect(steps[1]).not.toHaveProperty('times')
    expect(steps[2]).not.toHaveProperty('failed')
  })

  test('of a huge trace keeps what failed and what took the most time, in order', () => {
    const children = Array.from({ length: 400 }, (_, i) =>
      span(`${i}`, 'root', { self: i === 300 ? 90 : 1, failed: i === 200 }),
    )
    const { steps, omittedSteps } = outlineOf([span('root', null, { self: 5 }), ...children])
    expect(steps.length).toBeGreaterThan(100)
    expect(JSON.stringify(steps).length).toBeLessThan(MAX_ANSWER / 1.5)
    expect(steps.length + omittedSteps).toBe(401)
    const names = steps.map(({ name }) => name)
    expect(names.filter((name) => ['root', '200', '300'].includes(name))).toEqual(['root', '200', '300'])
  })

  test('has the message and the stack of an error once, however many steps it went through', () => {
    const error = { type: 'Error', message: 'No connection', stack: [], fingerprint: 'f' }
    const failed = { failed: true, error }
    const { steps } = outlineOf([span('root', null, failed), span('service', 'root', failed)])
    expect(steps.map((step) => step.error)).toEqual([error, { type: 'Error', fingerprint: 'f' }])
  })
})
