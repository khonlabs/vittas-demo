import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { ClickHouse } from '@vittas/clickhouse'
import { DEFAULT_RETENTION, type Storage } from '@vittas/contracts'
import { createDisk, type TestDisk } from './disk'
import { createInstallation, type Installation, setUp } from './installation'

const GB = 1_000_000_000
const DAYS = 12

let disk: TestDisk
let installation: Installation
let clickhouse: ClickHouse
let account: Awaited<ReturnType<typeof setUp>>

beforeAll(async () => {
  disk = await createDisk(6_500)
  installation = await createInstallation({ name: 'vittas-full-disk', webPort: 3396, ingestPort: 3397, disk })
  await installation.compose('up', '--detach', '--wait', 'web', 'ingest', 'worker')
  clickhouse = await installation.clickhouse()
  account = await setUp(installation)
  await fillDays()
}, 240_000)
afterAll(async () => {
  await clickhouse.close()
  await installation.remove()
  await disk.remove()
}, 60_000)

/** About 160 MB of logs for each of the last days, which no compression makes smaller */
async function fillDays() {
  // What a merge leaves behind counts as space that comes back, and then it is chance how many days go at once
  await clickhouse.client.command({ query: 'SYSTEM STOP MERGES logs' })
  await clickhouse.client.command({
    query: `
      INSERT INTO logs (project_id, service, environment, time, level, message)
      SELECT {projectId: UUID}, 'shop', 'production', now64(6) - toIntervalDay(number % ${DAYS}), 'info', randomString(4000)
      FROM numbers(${DAYS * 40_000})
      SETTINGS max_block_size = 10000, max_insert_block_size = 100000`,
    query_params: { projectId: account.projectId },
  })
}

const daysLeft = async () => {
  const result = await clickhouse.client.query({
    query: `SELECT DISTINCT dateDiff('day', toDate(time), today()) AS ago FROM logs WHERE service = 'shop' ORDER BY ago`,
    format: 'JSONEachRow',
  })
  return (await result.json<{ ago: number }>()).map(({ ago }) => ago)
}

/** One line of a log through the receiver, and how many of them are stored */
const sendLine = (message: string) =>
  fetch(`${installation.ingest}/v1/logs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-vittas-key': account.apiKey },
    body: JSON.stringify({
      resourceLogs: [
        {
          resource: { attributes: [{ key: 'service.name', value: { stringValue: 'sender' } }] },
          scopeLogs: [
            { logRecords: [{ timeUnixNano: `${Date.now()}000000`, body: { stringValue: message } }] },
          ],
        },
      ],
    }),
  })
const isStored = async (message: string) => {
  const result = await clickhouse.client.query({
    query: 'SELECT 1 FROM logs WHERE service = {service: String} AND message = {message: String}',
    query_params: { service: 'sender', message },
    format: 'JSONEachRow',
  })
  return (await result.json()).length === 1
}

const readStorage = async () =>
  (await installation.api<Storage>('/settings/storage', { cookie: account.cookie })).data
const logOf = async (service: string) => (await installation.compose('logs', service)).text()

async function until(isTrue: () => Promise<boolean>) {
  while (!(await isTrue().catch(() => false))) await Bun.sleep(1_000)
}

test('when another program fills the disk to the last byte, the oldest days make room, and the page says so', async () => {
  expect(await daysLeft()).toHaveLength(DAYS)
  const deleteFile = await disk.fill(0)
  await until(async () => (await readStorage()).earlyDeletion !== null)
  expect(await daysLeft()).toEqual([0, 1, 2, 3])
  expect(await logOf('worker')).toContain('days were deleted that the settings would have kept')
  const { earlyDeletion } = await readStorage()
  expect(earlyDeletion!.bytes).toBeGreaterThan(GB)

  await sendLine('after making room')
  await until(() => isStored('after making room'))
  await deleteFile()
})

test('with nothing old left to delete, new data waits, and everything else still works', async () => {
  const deleteFile = await disk.fill(0.5 * GB)
  await sendLine('waits for space')
  await until(async () => (await logOf('ingest')).includes('The disk is full, so nothing is stored'))
  await until(async () => (await logOf('worker')).includes('The disk is full, so nothing new is stored'))
  const { disk: seen } = await readStorage()
  expect(seen.freeBytes).toBeLessThan(seen.stopBytes)
  const { cookie } = account
  await installation.api('/settings/storage', { cookie, method: 'PUT', body: DEFAULT_RETENTION })
  expect(await daysLeft()).toEqual([0, 1, 2, 3])
  expect(await isStored('waits for space')).toBe(false)

  await deleteFile()
  await until(() => isStored('waits for space'))
})
