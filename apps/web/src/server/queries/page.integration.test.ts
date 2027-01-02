import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { PageAddress, RequestsQuery } from '@vittas/contracts'
import { type Span, windowOf } from '@vittas/core'
import {
  createTestDatabases,
  createTestProject,
  logLine,
  requestSpan,
  storeLogs,
  storeTraces,
} from '@vittas/testing'
import { logPageOf, selectLogs } from './logs'
import { pageOf, selectRequests } from './requests'

const SECOND = 1000
const NOW = Date.now()

let db: Awaited<ReturnType<typeof createTestDatabases>>

beforeAll(async () => {
  db = await createTestDatabases()
})
afterAll(() => db.drop())

const newProject = async () => (await createTestProject(db.postgres)).project

/** `count` requests that started at these moments, four in each millisecond and all equally long */
const requests = (count: number, startMs: number) =>
  Array.from({ length: count }, (_, i): [Span] => [
    requestSpan({ startMs: startMs + Math.floor(i / 4), durationMs: 20 }),
  ])

const readerOf =
  (project: Awaited<ReturnType<typeof newProject>>) =>
  async (query: Partial<RequestsQuery>, page?: PageAddress) =>
    pageOf(await selectRequests(db.clickhouse, project, {}, windowOf('1h')), {
      range: '1h',
      sort: 'time',
      order: 'desc',
      ...query,
      page,
    })

for (const [name, query] of [
  ['latest', {}],
  ['oldest', { order: 'asc' }],
  ['slowest', { sort: 'duration' }],
] as const)
  test(`going through the ${name} requests shows each one once, while new and late ones arrive`, async () => {
    const project = await newProject()
    const read = readerOf(project)
    const first = requests(160, NOW - 600 * SECOND)
    await storeTraces(db.clickhouse, project.id, first)
    const seen: string[] = []
    let page = await read(query)
    for (let round = 0; ; round++) {
      seen.push(...page.items.map(({ id }) => id))
      if (!page.next) break
      // Some have only just started, and others were on their way for a while and belong before what was read
      await storeTraces(db.clickhouse, project.id, [
        ...requests(5, NOW - 60 * SECOND + round),
        ...requests(3, NOW - 599 * SECOND + round),
      ])
      page = await read(query, page.next)
    }
    expect(seen).toHaveLength(new Set(seen).size)
    expect(first.filter(([request]) => !seen.includes(request.traceId))).toEqual([])
  })

test('a page keeps its requests when new ones arrive, says how many come before it, and leads back to the page before', async () => {
  const project = await newProject()
  const read = readerOf(project)
  await storeTraces(db.clickhouse, project.id, requests(60, NOW - 600 * SECOND))
  const idsOf = ({ items }: Awaited<ReturnType<typeof read>>) => items.map(({ id }) => id)
  const first = await read({})
  const second = await read({}, first.next!)
  expect([first, second].map(({ start, total }) => [start, total])).toEqual([
    [0, 60],
    [25, 60],
  ])
  expect(first.previous).toBeNull()

  await storeTraces(db.clickhouse, project.id, requests(7, NOW - 60 * SECOND))
  const again = await read({}, first.next!)
  expect(idsOf(again)).toEqual(idsOf(second))
  expect(again).toMatchObject({ start: 32, total: 67 })
  const back = await read({}, again.previous!)
  expect(idsOf(back)).toEqual(idsOf(first))
  expect(back.start).toBe(7)
  const top = await read({}, back.previous!)
  expect(top).toMatchObject({ start: 0, previous: null })
  expect(top.items).toHaveLength(25)
  const last = await read({}, again.next!)
  expect(last).toMatchObject({ start: 57, next: null })
  expect(last.items).toHaveLength(10)
})

test('a list starts from its top when everything on its open page has expired', async () => {
  const project = await newProject()
  const read = readerOf(project)
  await storeTraces(db.clickhouse, project.id, requests(3, NOW - 60 * SECOND))
  const page = await read({}, `after_${NOW - 600 * SECOND}_ffff_1`)
  expect(page).toMatchObject({ start: 0, total: 3, previous: null, next: null })
})

test('going through logs shows every line once, also when an app wrote the same line many times at once', async () => {
  const project = (await newProject()).id
  const line = (timeMs: number, message: string) => logLine({ timeMs, message, attributes: {} })
  const same = Array.from({ length: 250 }, () => line(NOW - 20 * SECOND, 'Retrying'))
  const others = Array.from({ length: 170 }, (_, i) =>
    line(NOW - 30 * SECOND + Math.floor(i / 50), `Order ${i}`),
  )
  await storeLogs(db.clickhouse, project, [...same, ...others])
  const read = (page?: PageAddress) => logPageOf(selectLogs(db.clickhouse, project, {}, windowOf('1h')), page)
  const seen: string[] = []
  const starts: number[] = []
  let page = await read()
  for (;;) {
    starts.push(page.start)
    seen.push(...page.items.map(({ message }) => message))
    if (!page.next) break
    await storeLogs(db.clickhouse, project, [line(NOW - 5 * SECOND, 'Just now')])
    page = await read(page.next)
  }
  expect(starts).toEqual([0, 101, 202, 303, 404])
  expect(seen.filter((message) => message === 'Retrying')).toHaveLength(250)
  expect(new Set(seen.filter((message) => message.startsWith('Order'))).size).toBe(170)
  expect(seen).toHaveLength(420)
})
