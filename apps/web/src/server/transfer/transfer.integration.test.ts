import { expect, setDefaultTimeout, spyOn, test } from 'bun:test'
import { cp, mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TELEMETRY_TABLES } from '@vittas/clickhouse'
import { EmailSetting, type InstallationManifest } from '@vittas/contracts'
import { createApiKey, hashToken, readRetention, saveRetention, schema } from '@vittas/postgres'
import { sql } from 'drizzle-orm'
import { lockSetup } from '../queries/accounts'
import type { Entry } from './archive'
import { createExports } from './running-transfers'
import { dropScratches } from './scratch'
import {
  createInstallation,
  createUsedInstallation,
  DAY,
  download,
  EMAIL,
  entriesIn,
  open,
  OWNER,
  PASSWORD,
  RETENTION,
  seal,
  telemetryRows,
  upload,
} from './test-installation'

/* Files and installations that are not as simple as a new installation with a file of the same version. */

setDefaultTimeout(60_000)

const PACKAGES = join(import.meta.dir, '../../../../../packages')
const FIXTURES = join(import.meta.dir, 'fixtures')
const DAMAGED = { detail: expect.stringContaining('missing or was changed') }

const manifestWith = ({
  migrations = { postgres: [], clickhouse: [] },
  contents = {},
}: {
  migrations?: InstallationManifest['migrations']
  contents?: Partial<InstallationManifest['contents']>
}): Entry => {
  const manifest: InstallationManifest = {
    format: 1,
    createdAt: Date.now(),
    migrations,
    secret: '',
    contents: { organizations: [], accounts: 0, telemetry: null, ...contents },
  }
  return { name: 'manifest.json', bytes: new TextEncoder().encode(JSON.stringify(manifest)) }
}

test('an installation that is in use keeps what it has and gets the rest', async () => {
  await using old = await createUsedInstallation(Date.now() - DAY)
  const [friend] = await old.db.postgres
    .insert(schema.user)
    .values({ name: 'Mali', email: 'mali@example.com', isOperator: true })
    .returning()
  const [stranger] = await old.db.postgres
    .insert(schema.user)
    .values({ name: 'Left', email: 'left@example.com' })
    .returning()
  await old.db.postgres
    .insert(schema.organizationMember)
    .values({ organizationId: old.organizationId, userId: friend!.id, role: 'member' })

  await using used = await createInstallation()
  const mine = used.as(
    await used.setUp({ ...OWNER, name: 'Tak here', password: 'the password used here' }, 'New'),
  )
  const [own] = (await mine.organizations.get()).data!
  await mine.organizations({ organization: own!.id }).projects.post({ name: 'Shop' })
  await used.context.settings.save(EmailSetting, { ...EMAIL, apiKey: 're_here' })
  await saveRetention(used.db.postgres, { ...RETENTION, detailDays: 7 })

  const { file } = await download(old.as(old.cookie))
  expect(await upload(mine, file)).toMatchObject({ state: 'done' })

  const users = await used.db.postgres.select().from(schema.user).orderBy(schema.user.email)
  expect(users.map(({ email, name, isOperator }) => ({ email, name, isOperator }))).toEqual([
    { email: 'mali@example.com', name: 'Mali', isOperator: false },
    { email: 'tak@example.com', name: 'Tak here', isOperator: true },
  ])
  expect(users.map(({ id }) => id)).not.toContain(stranger!.id)
  expect(await used.signIn(OWNER)).toBe('')
  expect((await mine.projects.get()).data!.map(({ slug }) => slug).toSorted()).toEqual(['shop', 'shop-2'])
  expect(
    (await mine.organizations.get()).data!.map(({ name, role }) => `${name}: ${role}`).toSorted(),
  ).toEqual(['Backend: owner', 'New: owner'])
  const [rule] = await used.db.postgres.select().from(schema.alertRule)
  expect(rule!.createdBy).toBe(users.find(({ email }) => email === OWNER.email)!.id)
  expect(await used.context.settings.read(EmailSetting)).toMatchObject({ apiKey: 're_here' })
  expect(await readRetention(used.db.postgres)).toEqual({ ...RETENTION, detailDays: 7 })
})

test('someone who changed their email and password after the export keeps both', async () => {
  await using used = await createUsedInstallation(Date.now() - DAY)
  const { postgres } = used.db
  const owner = used.as(used.cookie)
  const { file } = await download(owner)
  const changed = { email: 'tak.new@example.com', password: 'the password chosen later' }
  const { password } = await used.context.auth.$context
  await postgres.update(schema.user).set({ email: changed.email })
  await postgres.update(schema.account).set({ password: await password.hash(changed.password) })
  await postgres.delete(schema.organization)

  expect(await upload(owner, file)).toMatchObject({ state: 'done' })
  expect((await owner.projects.get()).data).toMatchObject([{ slug: 'shop' }])
  expect(await postgres.$count(schema.user)).toBe(1)
  expect(await postgres.$count(schema.account)).toBe(1)
  expect(await used.signIn({ ...changed, password: OWNER.password })).toBe('')
  expect(await used.signIn(changed)).not.toBe('')
})

test('without telemetry, the file has the rest and apps can go on sending with their API key', async () => {
  await using old = await createUsedInstallation(Date.now())
  const { secret } = await createApiKey(old.db.postgres, { projectId: old.projectId, name: 'App' })
  const { file } = await download(old.as(old.cookie), { telemetry: false })
  await using fresh = await createInstallation()
  expect(await upload(fresh.as(), file)).toMatchObject({ state: 'done' })
  const keys = await fresh.db.postgres.select().from(schema.apiKey)
  expect(keys.map(({ keyHash }) => keyHash)).toContain(hashToken(secret))
  expect(await telemetryRows(fresh, 'requests')).toBeEmpty()
})

test('someone who closes the page during an export leaves nothing in the log', async () => {
  await using old = await createUsedInstallation(Date.now())
  const logged = spyOn(old.context.log, 'error')
  const exports = createExports(old.context)
  const id = exports.start('me', { password: PASSWORD, telemetry: true })
  const { file } = await exports.download('me', id)
  const reader = file.getReader()
  const firstPart = reader.read()
  await reader.cancel()
  await firstPart
  await Bun.sleep(0)
  expect(exports.statusOf('me', id).state).toBe('failed')
  expect(logged).not.toHaveBeenCalled()
})

test('a file from an older version is brought up to date by the migrations that came after it', async () => {
  const older = await mkdtemp(join(tmpdir(), 'vittas-older-'))
  const without = ['20261226170243_assistant_organizations', '0007_request_sizes.sql']
  for (const store of ['postgres', 'clickhouse'])
    await cp(join(PACKAGES, store, 'migrations'), join(older, store), {
      recursive: true,
      filter: (source) => !without.some((name) => source.endsWith(name)),
    })
  await using old = await createUsedInstallation(Date.now(), {
    migrations: { postgres: join(older, 'postgres'), clickhouse: join(older, 'clickhouse') },
  })
  const { file } = await download(old.as(old.cookie))
  await using fresh = await createInstallation()
  expect(await upload(fresh.as(), file)).toMatchObject({ state: 'done' })
  expect(await fresh.db.postgres.$count(schema.assistantOrganization)).toBe(0)
  expect((await telemetryRows(fresh, 'requests'))[0]).toMatchObject({ request_bytes: null })
})

test('a file that is damaged anywhere changes nothing', async () => {
  await using old = await createUsedInstallation(Date.now())
  const { file } = await download(old.as(old.cookie))
  await using fresh = await createInstallation()
  expect((await open(fresh.as(), file.subarray(0, -1000))).error?.value).toMatchObject(DAMAGED)

  // Large enough that its end is not in the part that is read before the import
  const messages = crypto.getRandomValues(new Uint8Array(3 * 1024 * 1024)).toBase64()
  const log = { project_id: old.projectId, time: '2026-01-01 00:00:00', level: 'info', message: messages }
  const large = await seal([
    ...(await entriesIn(file)),
    {
      name: `clickhouse/${old.projectId}/logs/00002.jsonl.zst`,
      bytes: await Bun.zstdCompress(JSON.stringify(log)),
    },
  ])
  expect(await upload(fresh.as(), large.subarray(0, -1000))).toEqual({ state: 'failed', ...DAMAGED })
  expect((await fresh.as().session.get()).data!.needsSetup).toBe(true)
  expect(await telemetryRows(fresh, 'requests')).toBeEmpty()

  expect(await upload(fresh.as(), large)).toMatchObject({ state: 'done' })
  expect(await telemetryRows(fresh, 'logs')).toHaveLength(4)
})

test('an import that is cut off before its projects are there leaves no telemetry behind', async () => {
  await using old = await createUsedInstallation(Date.now())
  const { file } = await download(old.as(old.cookie))
  await using fresh = await createInstallation()
  const { postgres } = fresh.db
  const waiting = sql`
    select from pg_locks join pg_database on pg_database.oid = database
    where datname = current_database() and locktype = 'advisory' and not granted`

  // Holds up the import between the telemetry and the projects
  const importing = await postgres.transaction(async (tx) => {
    await lockSetup(tx)
    const status = upload(fresh.as(), file)
    while ((await postgres.execute(waiting)).length === 0) await Bun.sleep(20)
    for (const table of TELEMETRY_TABLES) expect(await telemetryRows(fresh, table)).not.toBeEmpty()
    // What web does when it starts again
    await dropScratches(fresh.context)
    return { status }
  })
  expect(await importing.status).toMatchObject({ state: 'failed' })
  for (const table of TELEMETRY_TABLES) expect(await telemetryRows(fresh, table)).toBeEmpty()
  expect(await postgres.$count(schema.telemetryImport)).toBe(0)

  expect(await upload(fresh.as(), file)).toMatchObject({ state: 'done' })
  await dropScratches(fresh.context)
  expect(await telemetryRows(fresh, 'requests')).toHaveLength(2)
  expect(await postgres.$count(schema.telemetryImport)).toBe(1)
})

test('an import is done once its projects are there, also when cleaning up after it fails', async () => {
  await using old = await createUsedInstallation(Date.now())
  const { file } = await download(old.as(old.cookie))
  await using fresh = await createInstallation()
  const { client } = fresh.db.clickhouse
  const command = client.command.bind(client)
  const usesClickHouse = spyOn(client, 'command').mockImplementation(async (params) => {
    if ((await fresh.db.postgres.$count(schema.project)) > 0) throw new Error('ClickHouse is away')
    return command(params)
  })
  expect(await upload(fresh.as(), file)).toMatchObject({ state: 'done' })
  usesClickHouse.mockRestore()
  for (const table of TELEMETRY_TABLES) expect(await telemetryRows(fresh, table)).not.toBeEmpty()
  await dropScratches(fresh.context)
})

test('an import that is canceled or left behind makes room for the next one', async () => {
  await using old = await createUsedInstallation(Date.now())
  const { file } = await download(old.as(old.cookie))
  await using fresh = await createInstallation()
  const start = async () => {
    const { data } = await open(fresh.as(), file)
    const running = fresh.as().imports({ import: data!.id })
    await running.parts({ part: 0 }).put({ bytes: new File([file.slice(0, 1000)], 'part') })
    return () => running.get()
  }
  const first = await start()
  const second = await start()
  expect((await first()).status).toBe(410)
  expect((await second()).data).toEqual({ state: 'receiving' })
  expect(await upload(fresh.as(), file)).toMatchObject({ state: 'done' })
})

test('the first part of a file is enough to see what is inside', async () => {
  await using fresh = await createInstallation()
  const projects = Array.from({ length: 5000 }, (_, n) => ({ id: crypto.randomUUID(), name: `Project ${n}` }))
  const file = await seal([
    manifestWith({ contents: { organizations: [{ id: crypto.randomUUID(), name: 'Backend', projects }] } }),
    { name: 'postgres/user/00001.jsonl.zst', bytes: crypto.getRandomValues(new Uint8Array(2 * 1024 * 1024)) },
  ])
  const { data } = await open(fresh.as(), file)
  expect(data!.contents.organizations[0]!.projects).toEqual(projects)
})

test('when many people open a file at once, the last ones hear that they have to wait', async () => {
  await using fresh = await createInstallation()
  const file = await seal([manifestWith({})])
  const answers = await Promise.all(Array.from({ length: 8 }, () => open(fresh.as(), file)))
  const refused = answers.filter(({ status }) => status === 409)
  expect(answers.filter(({ status }) => status === 200)).toHaveLength(5)
  expect(refused).toHaveLength(3)
  expect(refused[0]!.error?.value).toMatchObject({ detail: expect.stringContaining('Try again') })
  expect((await open(fresh.as(), file)).status).toBe(200)
})

test('nobody can go on opening files without an account, and a wrong password makes room for the next', async () => {
  await using fresh = await createInstallation()
  const file = await seal([manifestWith({})])
  const statuses = []
  for (let time = 0; time < 21; time++) statuses.push((await open(fresh.as(), file, 'a guess')).status)
  expect(statuses).toEqual([...Array(20).fill(422), 429])
})

test('a file from a newer version is refused with what to do about it', async () => {
  const file = await seal([
    manifestWith({ migrations: { postgres: ['20990101000000_future'], clickhouse: [] } }),
  ])
  await using fresh = await createInstallation()
  const { error } = await open(fresh.as(), file)
  expect(error?.value).toMatchObject({ detail: expect.stringContaining('newer version') })
  const { error: other } = await open(fresh.as(), new TextEncoder().encode('PK zip file'))
  expect(other?.value).toMatchObject({ detail: expect.stringContaining('not an export') })
})

test.each(await readdir(FIXTURES))('%s, kept from an older version, can still be imported', async (name) => {
  const file = await Bun.file(join(FIXTURES, name)).bytes()
  await using fresh = await createInstallation()
  expect(await upload(fresh.as(), file)).toEqual({ state: 'done', lostSettings: 0 })

  const [project] = (await fresh.as(await fresh.signIn(OWNER)).projects.get()).data!
  expect(project).toMatchObject({ name: 'Shop' })
  // A migration may drop the rest
  expect(await telemetryRows(fresh, 'requests')).not.toBeEmpty()
})
