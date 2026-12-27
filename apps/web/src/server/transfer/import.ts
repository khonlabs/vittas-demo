import { attachTelemetry, removeTelemetry, TELEMETRY_TABLES, writeTelemetry } from '@vitthas/clickhouse'
import { type ExportContents, type ExportManifest, ExportManifestSchema } from '@vitthas/contracts'
import { readRows, schema, writeRows } from '@vitthas/postgres'
import { eq, inArray } from 'drizzle-orm'
import type { Context } from '../context'
import { AlreadySetUpError, ExportPasswordError, NewerExportError, NotAnExportError } from '../errors'
import { isSetUp, lockSetup } from '../queries/accounts'
import { adapt } from './adapt'
import { type Entry, openArchive } from './archive'
import { createScratch, requireKnown, type Scratch } from './scratch'
import { COPIED_TABLES } from './tables'

const { organization, project, telemetryImport, user } = schema

/** What every file that `age` encrypted starts with */
const AGE_HEADER = 'age-encryption.org/v1\n'

async function readManifest(entries: AsyncGenerator<Entry, void, void>): Promise<ExportManifest> {
  const { value: first } = await entries.next()
  if (first?.name !== 'manifest.json') throw new NotAnExportError()
  const manifest: { format?: unknown } = JSON.parse(new TextDecoder().decode(first.bytes))
  if (manifest.format !== 1) throw new NewerExportError()
  const parsed = ExportManifestSchema.parse(manifest)
  await requireKnown(parsed.migrations)
  return parsed
}

/** Which organizations and projects of a file are here already */
async function existingIn({ postgres }: Context, { organizations }: ExportContents) {
  const inFile = organizations.flatMap(({ id, projects }) => [id, ...projects.map((row) => row.id)])
  const found = await Promise.all(
    [organization, project].map((table) =>
      postgres.select({ id: table.id }).from(table).where(inArray(table.id, inFile)),
    ),
  )
  return found.flat().map(({ id }) => id)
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

/** Reads what is in a file from its first part */
export async function previewOf(context: Context, password: string, start: Uint8Array) {
  if (!Buffer.from(start).toString('latin1', 0, AGE_HEADER.length).startsWith(AGE_HEADER))
    throw new NotAnExportError()
  const entries = await openArchive(password, inPieces(start)).catch(() => {
    throw new ExportPasswordError()
  })
  const { createdAt, contents } = await readManifest(entries)
  return { createdAt, contents, existing: await existingIn(context, contents) }
}

const PART_NAME = /^(?:postgres|clickhouse\/(?<projectId>[0-9a-f-]{36}))\/(?<table>\w+)\/\d+\.jsonl\.zst$/

async function load({ postgres, clickhouse }: Scratch, entries: AsyncIterable<Entry>, wanted: Set<string>) {
  for await (const { name, bytes } of entries) {
    const { projectId, table } = PART_NAME.exec(name)?.groups ?? {}
    if (!table) throw new Error(`Unexpected ${name} in the file`)
    if (projectId && !wanted.has(projectId)) continue
    const rows = await Bun.zstdDecompress(bytes)
    if (projectId) await writeTelemetry(clickhouse, table, rows)
    else await writeRows(postgres, table, rows.toString().split('\n'))
  }
}

const copyRows = ({ postgres }: Context, file: Scratch, isEmpty: boolean) =>
  postgres.transaction(async (tx) => {
    await lockSetup(tx)
    if (isEmpty && (await isSetUp(tx))) throw new AlreadySetUpError()
    await file.postgres.transaction(async (source) => {
      for (const table of COPIED_TABLES)
        for await (const lines of readRows(source, table))
          // Someone who has an account here keeps it
          await writeRows(tx, table, lines, { skipExisting: table === user })
    })
  })

/** Adds what is in the scratch databases to this installation. Returns once everything is there, or changes nothing. */
async function moveIn(context: Context, scratch: Scratch, manifest: ExportManifest, isEmpty: boolean) {
  const { postgres, clickhouse } = context
  const rows = await scratch.postgres.select({ id: project.id }).from(project)
  const projects = rows.map(({ id }) => id)
  const attach = (table: string) => attachTelemetry(clickhouse, table, scratch.database)
  // Left from a project that was deleted here, or from an import that ended at this point
  await removeTelemetry(clickhouse, projects)
  const id = crypto.randomUUID()
  // Before the telemetry is there, because the worker can delete what is old at any moment
  if (manifest.contents.telemetry && projects.length > 0)
    await postgres.insert(telemetryImport).values({ id, until: new Date(manifest.createdAt) })
  try {
    for (const table of TELEMETRY_TABLES) if (table !== 'usage_1d') await attach(table)
    await copyRows(context, scratch, isEmpty)
  } catch (error) {
    await removeTelemetry(clickhouse, projects)
    await postgres.delete(telemetryImport).where(eq(telemetryImport.id, id))
    throw error
  }
  // The worker looks here for telemetry of projects that are gone and deletes it, so the projects have to be there first
  await attach('usage_1d')
}

/**
 * Loads a file into databases of its own, brings them up to date, and only then adds them to this installation.
 * So nothing changes when anything about the file is wrong. `onLoaded` hears when all of it was read.
 */
export async function importFile(
  context: Context,
  { password, file }: { password: string; file: ReadableStream<Uint8Array> },
  onLoaded: () => void = () => {},
) {
  const entries = await openArchive(password, file)
  const manifest = await readManifest(entries)
  const { organizations } = manifest.contents
  const isEmpty = !(await isSetUp(context.postgres))
  const existing = await existingIn(context, manifest.contents)
  const wanted = organizations
    .filter(({ id }) => !existing.includes(id))
    .flatMap(({ projects }) => projects.map(({ id }) => id))
    .filter((id) => !existing.includes(id))
  const scratch = await createScratch(context, manifest.migrations)
  try {
    await load(scratch, entries, new Set(wanted))
    onLoaded()
    await scratch.upgrade()
    const lostSettings = await adapt(context, scratch, manifest, { isEmpty, existing })
    await moveIn(context, scratch, manifest, isEmpty)
    return { lostSettings }
  } finally {
    await scratch.drop()
  }
}
