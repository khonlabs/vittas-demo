import {
  attachTelemetry,
  deleteParts,
  diskOf,
  removeOtherTelemetry,
  removeTelemetry,
  storedParts,
  TELEMETRY_TABLES,
  writeTelemetry,
} from '@vittas/clickhouse'
import {
  type ExportContents,
  type ExportManifest,
  ExportManifestSchema,
  type InstallationManifest,
  type OrganizationManifest,
} from '@vittas/contracts'
import { DAY_MS } from '@vittas/core'
import { readRows, schema, writeRows } from '@vittas/postgres'
import { eq, inArray } from 'drizzle-orm'
import type { Context } from '../context'
import {
  AlreadySetUpError,
  DamagedExportError,
  DiskFullError,
  ExportPasswordError,
  InstallationExportError,
  NewerExportError,
  NotAnExportError,
  OrganizationExportError,
} from '../errors'
import { isSetUp, lockSetup, type Transaction } from '../queries/accounts'
import { adaptInstallation, adaptOrganization } from './adapt'
import { type Entry, openArchive, unpack } from './archive'
import { createScratch, requireKnown, type Scratch } from './scratch'
import { COPIED_TABLES, rowsOf, selectionOf } from './tables'

const { destination, organization, project, telemetryImport, user } = schema

/** What every file that `age` encrypted starts with */
const AGE_HEADER = 'age-encryption.org/v1\n'

async function readManifest(entries: AsyncGenerator<Entry, void, void>): Promise<ExportManifest> {
  const { value: first } = await entries.next()
  if (first?.name !== 'manifest.json') throw new NotAnExportError()
  const manifest: { format?: unknown } = JSON.parse(new TextDecoder().decode(first.bytes))
  if (manifest.format !== 1 && manifest.format !== 2) throw new NewerExportError()
  const parsed = ExportManifestSchema.parse(manifest)
  await requireKnown(parsed.migrations)
  return parsed
}

const idsIn = ({ organizations }: ExportContents) => ({
  organizations: organizations.map(({ id }) => id),
  projects: organizations.flatMap(({ projects }) => projects.map(({ id }) => id)),
})

/** Which of them are here already */
async function existingIn({ postgres }: Context, ids: ReturnType<typeof idsIn>) {
  const [organizations, projects] = await Promise.all([
    postgres
      .select({ id: organization.id })
      .from(organization)
      .where(inArray(organization.id, ids.organizations)),
    postgres.select({ id: project.id }).from(project).where(inArray(project.id, ids.projects)),
  ])
  return { organizations: organizations.map(({ id }) => id), projects: projects.map(({ id }) => id) }
}

/** In small pieces, because the end of a part of a file is an error, and one takes everything with it that was not read yet */
function inPieces(bytes: Uint8Array) {
  let at = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const end = at + 64 * 1024
      controller.enqueue(bytes.slice(at, end))
      at = end
      if (at >= bytes.length) controller.close()
    },
  })
}

/** Each kind of file has its own place to import it. An organization can't take in what belongs to everyone. */
function requirePlace({ format }: ExportManifest, organizationId?: string) {
  if (format === 1 && organizationId) throw new InstallationExportError()
  if (format === 2 && !organizationId) throw new OrganizationExportError()
}

type Start = {
  password: string
  /** The first part of the file */
  start: Uint8Array
  /** Where its projects go. Left out for a whole installation. */
  organizationId?: string
}

/** Reads what is in a file from its first part */
export async function previewOf(context: Context, { password, start, organizationId }: Start) {
  if (!Buffer.from(start).toString('latin1', 0, AGE_HEADER.length).startsWith(AGE_HEADER))
    throw new NotAnExportError()
  const entries = await openArchive(password, inPieces(start)).catch((error) => {
    throw error instanceof DamagedExportError ? error : new ExportPasswordError()
  })
  const manifest = await readManifest(entries)
  requirePlace(manifest, organizationId)
  const { createdAt, contents } = manifest
  const existing = await existingIn(context, idsIn(contents))
  return {
    createdAt,
    contents,
    // Its projects go to another organization, whether or not the old one is still here
    existing: organizationId ? existing.projects : [...existing.organizations, ...existing.projects],
  }
}

/** With less, both databases could stop working for everyone */
const NEEDED_BYTES = 2_000_000_000

async function requireRoom({ clickhouse }: Scratch) {
  const { totalBytes, freeBytes } = await diskOf(clickhouse)
  if (freeBytes < Math.min(NEEDED_BYTES, totalBytes / 20)) throw new DiskFullError()
}

const PART_NAME = /^(?:postgres|clickhouse\/(?<projectId>[0-9a-f-]{36}))\/(?<table>\w+)\/\d+\.jsonl\.zst$/

async function load(scratch: Scratch, entries: AsyncIterable<Entry>, wanted: Set<string>) {
  for await (const entry of entries) {
    const { projectId, table } = PART_NAME.exec(entry.name)?.groups ?? {}
    if (!table) throw new Error(`Unexpected ${entry.name} in the file`)
    if (projectId && !wanted.has(projectId)) continue
    await requireRoom(scratch)
    const rows = await unpack(entry)
    if (projectId) await writeTelemetry(scratch.clickhouse, table, rows)
    else await writeRows(scratch.postgres, table, rows.toString().split('\n'))
  }
}

/** Far more than telemetry can be kept */
const OLDEST_MS = 11 * 365 * DAY_MS

/**
 * Days that no app could have sent. A day in the future is never deleted, and takes room from the days that everyone shares
 * until it comes.
 */
async function removeImpossibleDays({ clickhouse }: Scratch) {
  const now = Date.now()
  const parts = await storedParts(clickhouse)
  await deleteParts(
    clickhouse,
    parts.filter(({ from, to }) => from > now + DAY_MS || to < now - OLDEST_MS),
  )
}

type Arrival = { id: string; projects: string[]; hasTelemetry: boolean }
type CopyRows = (tx: Transaction, source: Transaction) => Promise<void>

/** Adds what is in the scratch databases to this installation. The projects come last and all at once, so an import that dies here changes nothing. */
async function moveIn(
  { postgres, clickhouse }: Context,
  scratch: Scratch,
  { id, projects, hasTelemetry }: Arrival,
  copyRows: CopyRows,
) {
  // Anything can be in the file, also telemetry of a project that is here and has to stay as it is
  await removeOtherTelemetry(scratch.clickhouse, projects)
  // Left from a project that was deleted here
  await removeTelemetry(clickhouse, projects)
  // Before the telemetry is there, because the worker can delete what is old at any moment
  if (hasTelemetry && projects.length > 0) await postgres.insert(telemetryImport).values({ id, projects })
  for (const table of TELEMETRY_TABLES) await attachTelemetry(clickhouse, table, scratch.database)
  await postgres.transaction(async (tx) => {
    await scratch.postgres.transaction((source) => copyRows(tx, source))
    await tx.update(telemetryImport).set({ isFinished: true }).where(eq(telemetryImport.id, id))
  })
}

/** What is in the scratch databases, and which of it is here already. The list in the manifest can be older, or made up. */
async function comparedWith(context: Context, { postgres }: Scratch) {
  const [organizations, projects] = await Promise.all([
    postgres.select({ id: organization.id }).from(organization),
    postgres.select({ id: project.id }).from(project),
  ])
  return existingIn(context, {
    organizations: organizations.map(({ id }) => id),
    projects: projects.map(({ id }) => id),
  })
}

type Added<Manifest> = { id: string; manifest: Manifest }

/** Returns how many settings are lost */
async function addInstallation(
  context: Context,
  scratch: Scratch,
  { id, manifest, isEmpty }: Added<InstallationManifest> & { isEmpty: boolean },
) {
  const existing = await comparedWith(context, scratch)
  const lostSettings = await adaptInstallation(context, scratch, manifest, { isEmpty, existing })
  const rows = await scratch.postgres.select({ id: project.id }).from(project)
  const projects = rows.map((row) => row.id)
  const arrival = { id, projects, hasTelemetry: manifest.contents.telemetry !== null }
  await moveIn(context, scratch, arrival, async (tx, source) => {
    await lockSetup(tx)
    if (isEmpty && (await isSetUp(tx))) throw new AlreadySetUpError()
    for (const table of COPIED_TABLES)
      for await (const lines of readRows(source, table))
        // Someone who has an account here keeps it
        await writeRows(tx, table, lines, { skipExisting: table === user })
  })
  return lostSettings
}

/** Everything of the old organization goes to `organizationId`, which can also be the same one. */
async function addOrganization(
  context: Context,
  scratch: Scratch,
  { id, manifest, organizationId }: Added<OrganizationManifest> & { organizationId: string },
) {
  const { projects: existing } = await comparedWith(context, scratch)
  await adaptOrganization(context, scratch, manifest, { organizationId, existing })
  const from = selectionOf(manifest.contents, true)
  const rows = await scratch.postgres
    .select({ id: project.id })
    .from(project)
    .where(eq(project.organizationId, from.organizationId))
  const projectIds = rows.map((row) => row.id)
  const arrival = { id, projects: projectIds, hasTelemetry: manifest.contents.telemetry !== null }
  await moveIn(context, scratch, arrival, async (tx, source) => {
    for (const { table, where, replaced } of rowsOf({ ...from, projectIds })) {
      if (table === organization) continue
      // PostgreSQL ignores a name that a table has no column for
      const options = { where, replaced: { ...replaced, organization_id: organizationId } }
      for await (const lines of readRows(source, table, options))
        // The organization has some of these places already
        await writeRows(tx, table, lines, { skipExisting: table === destination })
    }
  })
}

let lastTurn: Promise<unknown> = Promise.resolve()

/** One after the other, because two imports of the same file would both find that its projects are not here yet */
function inTurn<Result>(work: () => Promise<Result>) {
  const turn = lastTurn.then(work)
  lastTurn = turn.catch(() => {})
  return turn
}

type Import = {
  id: string
  password: string
  file: ReadableStream<Uint8Array>
  /** Where its projects go. Left out for a whole installation. */
  organizationId?: string
}

/**
 * Loads a file into databases of its own, brings them up to date, and only then adds them to this installation.
 * So nothing changes when anything about the file is wrong. `onLoaded` hears when all of it was read.
 */
export async function importFile(
  context: Context,
  { id, password, file, organizationId }: Import,
  onLoaded: () => void = () => {},
) {
  const entries = await openArchive(password, file)
  const manifest = await readManifest(entries)
  requirePlace(manifest, organizationId)
  const isEmpty = !(await isSetUp(context.postgres))
  const { projects } = idsIn(manifest.contents)
  const existing = await existingIn(context, { organizations: [], projects })
  const scratch = await createScratch(context, id, manifest.migrations)
  try {
    await load(scratch, entries, new Set(projects.filter((project) => !existing.projects.includes(project))))
    onLoaded()
    await scratch.upgrade()
    await removeImpossibleDays(scratch)
    const lostSettings = await inTurn(async () => {
      if (manifest.format === 1) return addInstallation(context, scratch, { id, manifest, isEmpty })
      await addOrganization(context, scratch, { id, manifest, organizationId: organizationId! })
      return 0
    })
    return { lostSettings }
  } finally {
    await scratch.drop()
  }
}
