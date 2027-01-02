import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test'
import { TELEMETRY_TABLES } from '@vittas/clickhouse'
import { type ImportStatus, MAX_UPTIME_CHECKS } from '@vittas/contracts'
import { createApiKey, createOrganization, createProject, hashToken, schema } from '@vittas/postgres'
import { logLine, requestSpan, storeLogs, storeTraces } from '@vittas/testing'
import { eq, getTableName, isNotNull } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { insertAccount } from '../queries/accounts'
import { signUp } from '../test-app'
import { type Entry, unpack } from './archive'
import { COPIED_TABLES } from './tables'
import {
  createInstallation,
  createUsedInstallation,
  DAY,
  download,
  entriesIn,
  type Installation,
  open,
  OWNER,
  PASSWORD,
  postgresRows,
  seal,
  telemetryRows,
  upload,
} from './test-installation'

/* A customer takes the data of their organization along, and comes back with it later. Others use the same installation. */

setDefaultTimeout(60_000)

const LONG_AGO = Date.now() - 400 * DAY
const MALI = { name: 'Mali', email: 'mali@example.com', password: 'correct-horse-battery' }
const DAMAGED = { state: 'failed', detail: expect.stringContaining('missing or was changed') } as ImportStatus
const DONE: ImportStatus = { state: 'done', lostSettings: 0 }

let old: Awaited<ReturnType<typeof createUsedInstallation>>
/** Another project of the same organization */
let blog: string
/** A project of someone else */
let foreign: string
let secret: string
let organizationFile: Uint8Array
let projectFile: Uint8Array

const projectsOf = ({ db }: Installation) => db.postgres.select().from(schema.project)
const idsIn = async (installation: Installation, table: PgTable) =>
  (await postgresRows(installation, table)).map(({ id }) => String(id)).toSorted()

beforeAll(async () => {
  old = await createUsedInstallation(LONG_AGO)
  const { postgres, clickhouse } = old.db
  const { organizationId } = old
  blog = (await createProject(postgres, { organizationId, name: 'Blog' })).project.id
  const key = await createApiKey(postgres, { projectId: old.projectId, name: 'App' })
  secret = key.secret
  await createProject(postgres, { organizationId, name: 'Talad Shop', sample: 'ready' })
  const [everywhere] = await postgres
    .insert(schema.alertRule)
    .values({ organizationId, name: 'Down anywhere', condition: { metric: 'down' } })
    .returning()
  const [everyone] = await postgres
    .select()
    .from(schema.destination)
    .where(eq(schema.destination.kind, 'everyone'))
  await postgres
    .insert(schema.alertRuleDestination)
    .values({ ruleId: everywhere!.id, destinationId: everyone!.id })

  // Signing up would send a code by email here
  const { password } = await old.context.auth.$context
  const passwordHash = await password.hash(MALI.password)
  const ownerId = await postgres.transaction((tx) => insertAccount(tx, { ...MALI, passwordHash }))
  const agency = await createOrganization(postgres, { name: 'Secret agency', ownerId })
  const agencyProject = await createProject(postgres, { organizationId: agency.id, name: 'Submarine' })
  foreign = agencyProject.project.id
  await storeTraces(clickhouse, foreign, [[requestSpan()]])
  await storeTraces(clickhouse, blog, [[requestSpan({ startMs: LONG_AGO })]])

  const owner = old.as(old.cookie)
  organizationFile = (await download(owner, { of: owner.organizations({ organization: organizationId }) }))
    .file
  projectFile = (await download(owner, { of: owner.projects({ project: 'shop' }) })).file
})
afterAll(() => old.db.drop())

/** Someone with an organization in an installation that others use too */
async function createCustomer(installation: Installation, account = OWNER, organization = 'Back again') {
  const cookie = await signUp(installation.app, { ...account, organization })
  const client = installation.as(cookie)
  const [own] = (await client.organizations.get()).data!
  const into = client.organizations({ organization: own!.id })
  return { client, organizationId: own!.id, into, send: (file: Uint8Array) => upload(client, file, { into }) }
}

const textOf = async (entries: Entry[]) =>
  (
    await Promise.all(
      entries.map(async (entry) =>
        entry.name.endsWith('.zst')
          ? (await unpack(entry)).toString()
          : new TextDecoder().decode(entry.bytes),
      ),
    )
  ).join('\n')

test('the file of an organization has all of its projects, and nothing about people, keys or anyone else', async () => {
  const text = await textOf(await entriesIn(organizationFile))
  for (const own of ['Shop', 'Blog', 'Down anywhere', 'Too many errors', 'On call', '5000000000'])
    expect(text).toContain(own)
  const { secret: installationSecret } = await old.context.auth.$context
  const users = await old.db.postgres.select().from(schema.user)
  const accounts = await old.db.postgres.select().from(schema.account)
  for (const hidden of [
    installationSecret,
    ...users.flatMap(({ id, email }) => [id, email]),
    ...accounts.map(({ password }) => password!),
    ...(await old.db.postgres.select().from(schema.setting)).map(({ value }) => value),
    secret,
    'Secret agency',
    'Submarine',
    foreign,
    'Talad Shop',
  ])
    expect(text).not.toContain(hidden)
})

test('the file of a project has only that project, with its own rules and where they send', async () => {
  const text = await textOf(await entriesIn(projectFile))
  for (const own of ['Shop', 'Too many errors', 'On call']) expect(text).toContain(own)
  for (const other of [blog, 'Down anywhere', '5000000000', 'everyone', OWNER.email])
    expect(text).not.toContain(other)
})

test('the name of a file says which project or organization is in it, in any language', async () => {
  const { postgres } = old.db
  const { organizationId } = old
  const { project } = await createProject(postgres, { organizationId, name: 'ร้านค้า / "Online"' })
  const owner = old.as(old.cookie)
  const nameOf = async (of?: Parameters<typeof download>[1]) =>
    (await download(owner, { telemetry: false, ...of })).name.replace(/\d{4}-\d{2}-\d{2}/, 'DAY')
  expect(await nameOf({ of: owner.projects({ project: project.slug }) })).toBe(
    'vittas-ร้านค้า-Online-DAY.tar.age',
  )
  expect(await nameOf({ of: owner.organizations({ organization: organizationId }) })).toMatch(
    /^vittas-.+-DAY\.tar\.age$/,
  )
  expect(await nameOf()).toBe('vittas-DAY.tar.age')
  await postgres.delete(schema.project).where(eq(schema.project.id, project.id))
})

test('someone who comes back gets everything into their new organization, and stays its only member', async () => {
  await using cloud = await createInstallation()
  await createCustomer(cloud, MALI, 'Neighbor')
  const { client, organizationId, into, send } = await createCustomer(cloud)

  const { data: preview } = await open(into, organizationFile)
  expect(preview).toMatchObject({
    existing: [],
    contents: {
      accounts: 0,
      organizations: [{ name: 'Backend', projects: [{ name: 'Shop' }, { name: 'Blog' }] }],
    },
  })
  expect(await send(organizationFile)).toEqual(DONE)

  expect((await client.projects.get()).data!.map(({ slug }) => slug).toSorted()).toEqual(['blog', 'shop'])
  const projects = await projectsOf(cloud)
  for (const row of projects) expect(row).toMatchObject({ organizationId, createdBy: null })
  expect(await cloud.db.postgres.$count(schema.organization)).toBe(2)
  expect(await cloud.db.postgres.$count(schema.organizationMember)).toBe(2)

  // Nothing that was there gets lost on the way
  const left = (rows: { [column: string]: unknown }[]) =>
    rows.map(({ resolved_by: _, requested_by: __, created_by: ___, ...row }) => row)
  for (const table of [schema.deployment, schema.issue, schema.samplingPolicy, schema.uptimeResult])
    expect(left(await postgresRows(cloud, table))).toEqual(
      left(await postgresRows(old, table)).filter(({ project_id: id }) =>
        [undefined, old.projectId, blog].includes(id as string | undefined),
      ),
    )
  for (const table of [schema.alertRule, schema.alertIncident, schema.alertNotice, schema.delivery])
    expect([getTableName(table), await idsIn(cloud, table)]).toEqual([
      getTableName(table),
      await idsIn(old, table),
    ])
  // The one that waited for a message is old news by now
  expect(
    await cloud.db.postgres.select({ isTold: isNotNull(schema.alertIssue.noticeId) }).from(schema.alertIssue),
  ).toEqual([{ isTold: true }])
  const keys = await cloud.db.postgres.select().from(schema.apiKey)
  expect(keys.map(({ keyHash }) => keyHash)).toContain(hashToken(secret))
  for (const table of TELEMETRY_TABLES) {
    const mine = (await telemetryRows(old, table)).filter(
      (row) => (row as { project_id: string }).project_id !== foreign,
    )
    expect(await telemetryRows(cloud, table)).toEqual(mine)
  }

  const [rule] = await cloud.db.postgres
    .select()
    .from(schema.alertRule)
    .where(eq(schema.alertRule.name, 'Down anywhere'))
  const { data: alerts } = await client.projects({ project: 'blog' }).alerts.get()
  expect(alerts).toMatchObject([
    { id: rule!.id, allProjects: true, destinations: [{ kind: 'everyone', name: 'Everyone in Back again' }] },
  ])
  const { data: usage } = await into.usage.limit.get()
  expect(usage!.limit).toMatchObject({ limitBytes: 5_000_000_000 })

  // Importing it a second time adds nothing, and says so before
  const { data: again } = await open(into, organizationFile)
  expect(again!.existing.toSorted()).toEqual([old.projectId, blog].toSorted())
  expect(await send(organizationFile)).toEqual(DONE)
  expect(await projectsOf(cloud)).toEqual(projects)
  expect(await telemetryRows(cloud, 'requests')).toHaveLength(3)
  expect(await cloud.db.postgres.$count(schema.alertRule)).toBe(3)
  expect(await cloud.db.postgres.$count(schema.destination)).toBe(3)
})

test('a project that was deleted comes back to the organization that still has the rest', async () => {
  const at = Date.now() - DAY
  await using cloud = await createUsedInstallation(at)
  const owner = cloud.as(cloud.cookie)
  const into = owner.organizations({ organization: cloud.organizationId })
  const { file } = await download(owner, { of: owner.projects({ project: 'shop' }) })
  const requests = await telemetryRows(cloud, 'requests')
  const [limit] = await cloud.db.postgres.select().from(schema.usageLimit)
  const destinations = await idsIn(cloud, schema.destination)

  await owner.projects({ project: 'shop' }).delete()
  expect(await cloud.db.postgres.$count(schema.issue)).toBe(0)
  // The telemetry is still there until the worker finds out. It must not be counted twice.
  expect(await upload(owner, file, { into })).toEqual(DONE)
  expect(await telemetryRows(cloud, 'requests')).toEqual(requests)
  expect((await owner.projects.get()).data).toMatchObject([
    { slug: 'shop', organizationId: cloud.organizationId },
  ])
  expect(await cloud.db.postgres.$count(schema.issue)).toBe(2)
  expect(await cloud.db.postgres.$count(schema.errorFingerprint)).toBe(2)
  expect(await cloud.db.postgres.$count(schema.alertRule)).toBe(2)
  expect(await cloud.db.postgres.select().from(schema.usageLimit)).toEqual([limit!])
  expect(await idsIn(cloud, schema.destination)).toEqual(destinations)
})

test('what an organization has already stays, and only a name in a link that is taken changes', async () => {
  await using cloud = await createInstallation()
  const { client, organizationId, into, send } = await createCustomer(cloud)
  await into.projects.post({ name: 'Shop' })
  // Links with this one still lead to a project that is here
  await into.projects.post({ name: 'Blog' })
  await client.projects({ project: 'blog' }).patch({ name: 'Diary', slug: 'diary' })
  const [own] = await cloud.db.postgres
    .insert(schema.destination)
    .values({ organizationId, kind: 'webhook', name: 'Ours', target: 'https://hooks.example.com/secret' })
    .returning()
  await into.usage.limit.put({ limitBytes: 1_000_000_000, percents: [50], destinations: [own!.id] })

  expect(await send(organizationFile)).toEqual(DONE)
  expect((await client.projects.get()).data!.map(({ slug }) => slug).toSorted()).toEqual([
    'blog-2',
    'diary',
    'shop',
    'shop-2',
  ])
  expect((await into.usage.limit.get()).data!.limit).toEqual({
    limitBytes: 1_000_000_000,
    percents: [50],
    destinations: [own!.id],
  })
  expect((await into.destinations.get()).data!.destinations).toMatchObject([
    { kind: 'everyone', rules: [{ name: 'Down anywhere' }] },
    { id: own!.id, name: 'Ours', rules: [{ name: 'Too many errors' }] },
  ])
})

test('two people who import the same file at once get its projects only once', async () => {
  await using cloud = await createInstallation()
  const [tak, mali] = [await createCustomer(cloud), await createCustomer(cloud, MALI, 'Neighbor')]
  expect(await Promise.all([tak.send(projectFile), mali.send(projectFile)])).toEqual([DONE, DONE])
  expect(await projectsOf(cloud)).toHaveLength(1)
  expect(await telemetryRows(cloud, 'requests')).toHaveLength(2)
  expect(await cloud.db.postgres.$count(schema.telemetryImport)).toBe(1)
})

test('each kind of file says where it belongs when it is imported in the other place', async () => {
  const owner = old.as(old.cookie)
  const { file } = await download(owner)
  const whole = await open(owner.organizations({ organization: old.organizationId }), file)
  expect(whole.error?.value).toMatchObject({ detail: expect.stringContaining('whole installation') })
  await using fresh = await createInstallation()
  const part = await open(fresh.as(), projectFile)
  expect(part.error?.value).toMatchObject({
    detail: expect.stringContaining('settings of your organization'),
  })
})

test('only the person who started an export can follow and download it, and one at a time', async () => {
  const owner = old.as(old.cookie)
  const other = old.as(await old.signIn(MALI))
  const { data } = await owner
    .projects({ project: 'shop' })
    .exports.post({ password: PASSWORD, telemetry: false })
  const job = { export: data!.id }
  expect((await other.exports(job).get()).status).toBe(404)
  expect((await other.exports(job).file.get()).status).toBe(404)
  expect((await old.as().exports(job).file.get()).status).toBe(401)
  expect((await owner.exports(job).get()).data).toMatchObject({ state: 'waiting' })
  expect((await owner.exports(job).file.get()).status).toBe(200)
  // The file is there once
  expect((await owner.exports(job).file.get()).status).toBe(404)
})

test('sample data has no file, because anyone can create it again', async () => {
  const sample = old.as(old.cookie).projects({ project: 'talad-shop' })
  expect((await sample.exports.contents.get()).status).toBe(409)
  expect((await sample.exports.post({ password: PASSWORD, telemetry: false })).status).toBe(409)
})

/* Whoever knows the password of a file can also write one. Nothing in it may reach what others have here. */

type Row = Record<string, unknown>
const packed = async (name: string, rows: Row[]): Promise<Entry> => ({
  name: `${name}/00009.jsonl.zst`,
  bytes: await Bun.zstdCompress(rows.map((row) => JSON.stringify(row)).join('\n')),
})
/** The same entries with other rows in one table */
const changed = (entries: Entry[], table: string, change: (row: Row) => Row | Row[]) =>
  Promise.all(
    entries.map(async (entry) => {
      if (!entry.name.startsWith(`postgres/${table}/`)) return entry
      const rows = (await unpack(entry))
        .toString()
        .split('\n')
        .map((line) => JSON.parse(line) as Row)
      return packed(`postgres/${table}`, rows.flatMap<Row>(change))
    }),
  )

/** The same entry, with the rows of one project as rows of another */
async function rowsMoved(entry: Entry, { from, to }: { from: string; to: string }): Promise<Entry> {
  const isPacked = entry.name.endsWith('.zst')
  // Not every byte is text, because durations are kept as the state of a calculation
  const text = Buffer.from(isPacked ? await unpack(entry) : entry.bytes).toString('latin1')
  const bytes = Buffer.from(text.replaceAll(from, to), 'latin1')
  return { name: entry.name, bytes: isPacked ? await Bun.zstdCompress(bytes) : bytes }
}

test('a file that names the project of someone else changes nothing about it', async () => {
  await using cloud = await createInstallation()
  const victim = await createCustomer(cloud, MALI, 'Neighbor')
  await victim.into.projects.post({ name: 'Target' })
  const [target] = await projectsOf(cloud)
  await storeTraces(cloud.db.clickhouse, target!.id, [[requestSpan()]])
  await storeLogs(cloud.db.clickhouse, target!.id, [logLine()])
  const telemetryOfTarget = () =>
    Promise.all(
      TELEMETRY_TABLES.map(async (table) => {
        const rows = (await telemetryRows(cloud, table)) as Row[]
        return [table, rows.filter(({ project_id }) => project_id === target!.id)]
      }),
    )
  const before = await telemetryOfTarget()

  const [project] = await postgresRows(cloud, schema.project)
  const [neighbor] = await postgresRows(cloud, schema.organization)
  const [user] = await postgresRows(cloud, schema.user)
  const [deployment] = await postgresRows(old, schema.deployment)

  const { organizationId, send } = await createCustomer(cloud)
  const entries = await entriesIn(organizationFile)
  const telemetry = entries.filter(({ name }) => name.startsWith(`clickhouse/${old.projectId}/`))
  expect(telemetry).toHaveLength(TELEMETRY_TABLES.length)
  // The name of each entry has a project of the file, and its rows have the one of someone else
  const move = { from: old.projectId, to: target!.id }
  const planted = await Promise.all(telemetry.map((entry) => rowsMoved(entry, move)))
  const file = await seal([
    ...entries,
    await packed('postgres/organization', [neighbor]),
    await packed('postgres/user', [{ ...user, name: 'Renamed', is_operator: true }]),
    // The manifest lists none of these
    await packed('postgres/project', [
      { ...project, organization_id: old.organizationId, name: 'Stolen', slug: 'stolen' },
      { ...project, id: crypto.randomUUID(), name: 'Planted', slug: 'planted' },
    ]),
    await packed('postgres/deployment', [
      { ...deployment, id: crypto.randomUUID(), project_id: target!.id, version: 'fake' },
    ]),
    ...planted,
  ])
  expect(await send(file)).toMatchObject({ state: 'done' })

  const projects = await projectsOf(cloud)
  expect(projects.filter((row) => row.organizationId === victim.organizationId)).toEqual([target!])
  expect(projects.filter((row) => row.organizationId === organizationId)).toHaveLength(2)
  expect((await postgresRows(cloud, schema.user)).filter(({ id }) => id === user.id)).toEqual([user])
  expect(await cloud.db.postgres.$count(schema.deployment, eq(schema.deployment.projectId, target!.id))).toBe(
    0,
  )
  expect(await telemetryOfTarget()).toEqual(before)
})

test('a file with a project of its own and the IDs of everything that someone else has changes nothing', async () => {
  await using cloud = await createInstallation()
  const neighbor = await createCustomer(cloud, MALI, 'Neighbor')
  expect(await neighbor.send(projectFile)).toEqual(DONE)
  const { send } = await createCustomer(cloud)
  const everything = () =>
    Promise.all([
      ...COPIED_TABLES.map((table) => postgresRows(cloud, table)),
      ...TELEMETRY_TABLES.map((table) => telemetryRows(cloud, table)),
    ])
  const before = await everything()

  const move = { from: old.projectId, to: crypto.randomUUID() }
  const entries = (await entriesIn(projectFile)).map(async (entry) => ({
    ...(await rowsMoved(entry, move)),
    name: entry.name.replace(move.from, move.to),
  }))
  expect(await send(await seal(await Promise.all(entries)))).toMatchObject({ state: 'failed' })
  expect(await everything()).toEqual(before)
})

test('a file that points to a deploy and an uptime check of someone else gets neither', async () => {
  await using cloud = await createInstallation()
  const { postgres } = cloud.db
  const victim = await createCustomer(cloud, MALI, 'Neighbor')
  await victim.into.projects.post({ name: 'Target' })
  const [target] = await projectsOf(cloud)
  const projectId = target!.id
  const place = { projectId, service: 'api', environment: 'production' }
  await postgres
    .insert(schema.deployment)
    .values({ ...place, version: '9.9.9', source: 'reported', deployedAt: new Date() })
  await postgres
    .insert(schema.uptimeCheck)
    .values({ projectId, url: 'https://internal.example.com', intervalMinutes: 5 })
  const [deployment] = await postgresRows(cloud, schema.deployment)
  const [check] = await postgresRows(cloud, schema.uptimeCheck)

  const [project] = await postgresRows(cloud, schema.project)
  const planted = { ...project, id: crypto.randomUUID(), created_by: null }
  const [manifest, ...own] = await entriesIn(organizationFile)
  const pointing = await changed(
    await changed(own, 'issue', (row) => ({ ...row, suspect_deployment_id: deployment.id })),
    'alert_incident',
    (row) => ({ ...row, check_id: row.check_id && check.id }),
  )
  const file = await seal([
    manifest!,
    // A row can only point to one that is in the file too, so it has made up ones with the same IDs, in another organization
    await packed('postgres/organization', await postgresRows(cloud, schema.organization)),
    await packed('postgres/project', [planted]),
    await packed('postgres/deployment', [{ ...deployment, project_id: planted.id }]),
    await packed('postgres/uptime_check', [{ ...check, project_id: planted.id }]),
    ...pointing,
  ])
  const { send } = await createCustomer(cloud)
  expect(await send(file)).toEqual(DONE)

  const issues = await postgres.select().from(schema.issue)
  expect(issues.map(({ suspectDeploymentId }) => suspectDeploymentId)).toEqual([null, null])
  const incidents = await postgres.select().from(schema.alertIncident)
  expect(incidents.map(({ checkId }) => checkId)).toEqual([null])
  expect(await postgresRows(cloud, schema.deployment)).toContainEqual(deployment)
  expect(await postgresRows(cloud, schema.uptimeCheck)).toContainEqual(check)
})

test.each<[string, string, (row: Row) => Row | Row[]]>([
  ['a check that would run all the time', 'uptime_check', (row) => ({ ...row, interval_minutes: 0 })],
  ['an address that is not on the web', 'uptime_check', (row) => ({ ...row, url: 'file:///etc/passwd' })],
  [
    'more addresses than an organization can have',
    'uptime_check',
    (row) => [
      row,
      ...Array.from({ length: MAX_UPTIME_CHECKS }, (_, n) => ({
        ...row,
        id: crypto.randomUUID(),
        url: `https://shop.example.com/${n}`,
      })),
    ],
  ],
  ['a webhook that is not on the web', 'destination', (row) => ({ ...row, target: 'gopher://localhost' })],
  [
    'a rule over a year',
    'alert_rule',
    (row) => ({
      ...row,
      condition: {
        metric: 'p95',
        environment: null,
        routeId: null,
        threshold: 300,
        windowMinutes: 525_600,
      },
    }),
  ],
  ['a link that leads elsewhere', 'project', (row) => ({ ...row, slug: `../${String(row.slug)}` })],
  ['an old link that leads elsewhere', 'project', (row) => ({ ...row, former_slugs: ['../shop'] })],
])('a file with %s is refused', async (_, table, change) => {
  await using cloud = await createInstallation()
  const { send } = await createCustomer(cloud)
  const file = await seal(await changed(await entriesIn(organizationFile), table, change))
  expect(await send(file)).toEqual(DAMAGED)
  expect(await projectsOf(cloud)).toBeEmpty()
})

test('a file that names a table that no export has is refused', async () => {
  await using cloud = await createInstallation()
  const { send } = await createCustomer(cloud)
  const entries = await entriesIn(organizationFile)
  const places = ['postgres/session', 'postgres/pg_authid', `clickhouse/${blog}/schema_migrations`]
  for (const place of places)
    expect(await send(await seal([...entries, await packed(place, [])]))).toEqual(DAMAGED)
  expect(await projectsOf(cloud)).toBeEmpty()
})

test('telemetry from the future is left out, because it would never be deleted', async () => {
  await using cloud = await createInstallation()
  const { send } = await createCustomer(cloud)
  const at = (time: number) => ({
    project_id: blog,
    time: new Date(time).toISOString().replace('Z', ''),
    level: 'info',
    message: new Date(time).toISOString().slice(0, 4),
  })
  const logs = await packed(`clickhouse/${blog}/logs`, [at(Date.now()), at(Date.now() + 5000 * DAY)])
  expect(await send(await seal([...(await entriesIn(organizationFile)), logs]))).toEqual(DONE)
  const kept = (await telemetryRows(cloud, 'logs')) as Row[]
  expect(kept.filter(({ project_id }) => project_id === blog).map(({ message }) => message)).toEqual([
    String(new Date().getUTCFullYear()),
  ])
})

test('a small file that would take all memory is refused', async () => {
  await using cloud = await createInstallation()
  const { into, send } = await createCustomer(cloud)
  const zeros = {
    name: 'postgres/project/00009.jsonl.zst',
    bytes: await Bun.zstdCompress(Buffer.alloc(300_000_000)),
  }
  expect(await send(await seal([...(await entriesIn(projectFile)), zeros]))).toEqual(DAMAGED)

  // The line that says how much work the password takes
  const header = Buffer.from(projectFile.subarray(0, 200)).toString('latin1')
  const changed = Buffer.from(projectFile)
  changed.write('20', header.indexOf(' 17\n') + 1, 'latin1')
  const { error } = await open(into, changed)
  expect(error?.value).toMatchObject({ detail: expect.stringContaining('missing or was changed') })
})
