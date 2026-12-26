import { describe, expect, test } from 'bun:test'
import type { Span } from '@vitthas/contracts'
import { mcpAddress } from './address'
import { toText } from './answer'
import { outlineOf } from './outline'
import { PeriodSchema } from './period'

describe('the address that assistants connect to', () => {
  test('is under PUBLIC_URL, or on this machine without it', () => {
    expect(mcpAddress({ publicUrl: 'https://vitthas.example.com', port: 3000 })).toBe(
      'https://vitthas.example.com/mcp',
    )
    expect(mcpAddress({ port: 4319 })).toBe('http://localhost:4319/mcp')
  })

  test('is missing when other machines would reach it without HTTPS', () => {
    expect(mcpAddress({ publicUrl: 'http://192.168.1.20:4319', port: 4319 })).toBeUndefined()
  })
})

describe('what a model reads', () => {
  test('has dates it can read, short numbers and no empty fields', () => {
    const text = toText({ firstSeen: 0, start: 1200, p95: 12.345678, status: null, error: '' })
    expect(JSON.parse(text)).toEqual({
      firstSeen: '1970-01-01T00:00:00.000Z',
      start: 1200,
      p95: 12.35,
      error: '',
    })
  })

  test('says how much of a very long text is left out', () => {
    expect(JSON.parse(toText({ query: 'x'.repeat(2_500) })).query).toEndWith('x… (500 more characters)')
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

  test('of a huge trace keeps what failed and what took the most time, in order', () => {
    const children = Array.from({ length: 400 }, (_, i) =>
      span(`${i}`, 'root', { self: i === 300 ? 90 : 1, failed: i === 200 }),
    )
    const { steps, omittedSteps } = outlineOf([span('root', null, { self: 5 }), ...children])
    expect([steps.length, omittedSteps]).toEqual([150, 251])
    const names = steps.map(({ name }) => name)
    expect(names.filter((name) => ['root', '200', '300'].includes(name))).toEqual(['root', '200', '300'])
  })
})
