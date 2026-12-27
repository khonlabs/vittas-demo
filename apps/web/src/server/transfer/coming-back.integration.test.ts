import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test'
import { TELEMETRY_TABLES } from '@vitthas/clickhouse'
import { AiSetting, EmailSetting } from '@vitthas/contracts'
import { schema } from '@vitthas/postgres'
import { requestSpan, storeTraces } from '@vitthas/testing'
import { getTableName } from 'drizzle-orm'
import { COPIED_TABLES } from './tables'
import {
  type Client,
  createInstallation,
  createUsedInstallation,
  DAY,
  download,
  EMAIL,
  type Installation,
  open,
  OWNER,
  postgresRows,
  telemetryRows,
  upload,
} from './test-installation'

/* Someone exports everything, removes Vitthas, and imports the file into a new installation long after that. */

setDefaultTimeout(60_000)

const LONG_AGO = Date.now() - 400 * DAY

let old: Awaited<ReturnType<typeof createUsedInstallation>>
let fresh: Installation
let file: Uint8Array
let client: Client

beforeAll(async () => {
  old = await createUsedInstallation(LONG_AGO)
  fresh = await createInstallation()
  const exported = await download(old.as(old.cookie))
  file = exported.file
  expect((await old.as(old.cookie).exports({ export: exported.id }).get()).data).toMatchObject({
    state: 'done',
  })
})
afterAll(() => Promise.all([old.db.drop(), fresh.db.drop()]))

test('the file shows nothing without its password', async () => {
  expect(Buffer.from(file).includes('tak@example.com')).toBe(false)
  const { error } = await open(fresh.as(), file, 'another password')
  expect(error?.value).toMatchObject({ detail: expect.stringContaining('password does not open') })
})

test('before importing, the page says what is in the file', async () => {
  const { data } = await open(fresh.as(), file)
  expect(data).toMatchObject({
    existing: [],
    retentionDays: 30,
    contents: {
      accounts: 1,
      organizations: [{ name: 'Backend', projects: [{ name: 'Shop' }] }],
      telemetry: { from: Math.floor(LONG_AGO - 3 * DAY), to: Math.floor(LONG_AGO - 1000.123) },
    },
  })
})

test('without an account, the import works and everyone signs in as before', async () => {
  expect(await upload(fresh.as(), file)).toEqual({ state: 'done', lostSettings: 0 })
  client = fresh.as(await fresh.signIn(OWNER))
  expect((await client.session.get()).data!.user).toMatchObject({ name: 'Tak', isOperator: true })
  expect((await client.projects.get()).data).toMatchObject([{ slug: 'shop', name: 'Shop' }])
})

/** Changed on purpose, see the next tests */
const CHANGED = ['setting', 'alert_rule', 'alert_incident', 'notification_delivery', 'usage_notice']

test.each(COPIED_TABLES.map((table) => [getTableName(table), table] as const))(
  'every row of %s is the same',
  async (name, table) => {
    const [before, after] = await Promise.all([postgresRows(old, table), postgresRows(fresh, table)])
    expect(before).not.toBeEmpty()
    if (name === 'issue_explanation')
      expect(after).toEqual(before.filter(({ status }) => status !== 'pending'))
    else if (CHANGED.includes(name)) expect(after.map(({ id }) => id)).toEqual(before.map(({ id }) => id))
    else expect(after).toEqual(before)
  },
)

test.each([...TELEMETRY_TABLES])('every row of %s is the same', async (table) => {
  const [before, after] = await Promise.all([telemetryRows(old, table), telemetryRows(fresh, table)])
  expect(before).not.toBeEmpty()
  expect(after).toEqual(before)
})

test('old traces are kept for the whole retention, counted from the import', async () => {
  for (const table of ['requests', 'spans', 'logs', 'metric_points', 'request_stats_1m', 'error_groups'])
    await fresh.db.clickhouse.client.command({ query: `OPTIMIZE TABLE ${table} FINAL` })
  const { data } = await client.projects({ project: 'shop' }).traces({ trace: old.traceId }).get()
  expect(data!.spans).toHaveLength(2)

  const rows = await fresh.db.clickhouse.client.query({
    query: `SELECT toUnixTimestamp(min(delete_ttl_info_min)) * 1000 AS expires FROM system.parts
            WHERE database = currentDatabase() AND active AND table IN ('requests', 'spans', 'exceptions', 'logs')`,
    format: 'JSONEachRow',
  })
  const [{ expires }] = await rows.json<{ expires: number }>()
  expect(expires).toBeGreaterThan(Date.now() + 29 * DAY)
})

test('saved passwords and keys work with the secret of the new installation', async () => {
  const { settings } = fresh.context
  expect(await settings.read(EmailSetting)).toEqual(EMAIL)
  expect(await settings.of(old.organizationId).read(AiSetting)).toMatchObject({ apiKey: 'sk-secret' })
})

test('nothing that was going on during the export is sent or asked again', async () => {
  const { postgres } = fresh.db
  const [rule] = await postgres.select().from(schema.alertRule)
  expect(rule!.watchingSince.getTime()).toBeGreaterThan(Date.now() - 60_000)
  const [incident] = await postgres.select().from(schema.alertIncident)
  expect(incident!.endedAt).not.toBeNull()
  for (const table of [schema.notificationDelivery, schema.usageNotice]) {
    const [message] = await postgres.select().from(table)
    expect(message).toMatchObject({ status: 'failed', lastError: expect.stringContaining('exported') })
  }
})

test('importing the same file again adds nothing', async () => {
  const { data } = await open(client, file)
  expect(data!.existing.toSorted()).toEqual([old.organizationId, old.projectId].toSorted())
  expect(await upload(client, file)).toEqual({ state: 'done', lostSettings: 0 })
  expect(await telemetryRows(fresh, 'requests')).toHaveLength(2)
  expect((await client.projects.get()).data).toHaveLength(1)
})

test('after the first account, only the operator can import', async () => {
  expect((await open(fresh.as(), file)).status).toBe(401)
  expect((await fresh.as().exports.contents.get()).status).toBe(401)
})

test('what apps send after the import is added up with the old', async () => {
  const recordsOf = async (table: string) => {
    const rows = (await telemetryRows(fresh, table)) as { records?: number; requests?: number }[]
    return rows.reduce((sum, { records, requests }) => sum + (records ?? requests ?? 0), 0)
  }
  const [usage, stats] = [await recordsOf('usage_1d'), await recordsOf('request_stats_1m')]
  await storeTraces(fresh.db.clickhouse, old.projectId, [[requestSpan()]])
  // The request and its span
  expect(await recordsOf('usage_1d')).toBe(usage + 2)
  expect(await recordsOf('request_stats_1m')).toBe(stats + 1)
})
