import type { ExportManifest } from '@vitthas/contracts'
import { schema } from '@vitthas/postgres'
import { createSealer } from '@vitthas/runtime'
import { and, eq, getColumns, inArray, isNull, notExists, sql } from 'drizzle-orm'
import { getTableConfig } from 'drizzle-orm/pg-core'
import type { Context } from '../context'
import type { Scratch } from './scratch'
import { COPIED_TABLES } from './tables'

const {
  account,
  alertIncident,
  alertRule,
  delivery,
  issueExplanation,
  organization,
  organizationMember,
  project,
  retention,
  setting,
  uptimeCheck,
  user,
} = schema

type Stores = { here: Context['postgres']; file: Scratch['postgres'] }

/** What was going on during the export is over by now. Without this, an import would send messages about it. */
async function endUnfinishedWork(file: Scratch['postgres'], exportedAt: Date) {
  await file
    .update(delivery)
    .set({ status: 'failed', lastError: 'Vitthas was exported before it could send this.' })
    .where(eq(delivery.status, 'pending'))
  await file
    .update(alertIncident)
    .set({ endedAt: sql`greatest(${alertIncident.startedAt}, ${exportedAt.toISOString()}::timestamptz)` })
    .where(isNull(alertIncident.endedAt))
  await file.update(alertRule).set({ watchingSince: new Date() })
  // Nobody knows if an address that was down stayed down. The first check starts a new outage if it still is.
  await file.update(uptimeCheck).set({ downSince: null })
  await file.delete(issueExplanation).where(eq(issueExplanation.status, 'pending'))
}

/** Gives everything that points to one user to another one */
async function replaceUser(file: Scratch['postgres'], from: string, to: string) {
  await file
    .update(user)
    .set({ email: `${from}@replaced` })
    .where(eq(user.id, from))
  await file.insert(user).values({ id: to, name: '', email: `${to}@replaced` })
  for (const table of COPIED_TABLES)
    for (const { reference } of getTableConfig(table).foreignKeys) {
      const { columns, foreignTable } = reference()
      if (foreignTable !== user) continue
      const column = columns[0]!
      const [key] = Object.entries(getColumns(table)).find(([, candidate]) => candidate === column)!
      await file
        .update(table)
        .set({ [key]: to })
        .where(eq(column, from))
    }
  await file.delete(user).where(eq(user.id, from))
}

/**
 * Accounts are the same when their email is. The one that is here keeps its name and password, and joins the organizations of the file.
 * Only people of those organizations get an account, and none of them manages this installation.
 */
async function joinAccounts({ here, file }: Stores) {
  await file
    .delete(user)
    .where(notExists(file.select().from(organizationMember).where(eq(organizationMember.userId, user.id))))
  await file.update(user).set({ isOperator: false })
  const accounts = await file.select({ id: user.id, email: user.email }).from(user)
  const known = await here
    .select({ id: user.id, email: user.email })
    .from(user)
    .where(
      inArray(
        user.email,
        accounts.map(({ email }) => email),
      ),
    )
  for (const { id, email } of known) {
    const { id: old } = accounts.find((candidate) => candidate.email === email)!
    if (old !== id) await replaceUser(file, old, id)
    await file.delete(account).where(eq(account.userId, id))
  }
}

/** A slug is part of every link, so only one that is taken here gets a number */
async function renameSlugs({ here, file }: Stores) {
  const [taken, projects] = await Promise.all([
    here.select({ slug: project.slug }).from(project),
    file.select({ id: project.id, slug: project.slug }).from(project),
  ])
  const used = new Set([...taken, ...projects].map(({ slug }) => slug))
  const conflicts = new Set(taken.map(({ slug }) => slug))
  for (const { id, slug } of projects) {
    if (!conflicts.has(slug)) continue
    let n = 2
    while (used.has(`${slug}-${n}`)) n++
    used.add(`${slug}-${n}`)
    await file
      .update(project)
      .set({ slug: `${slug}-${n}` })
      .where(eq(project.id, id))
  }
}

/** Encrypts the settings with the secret of this installation. Returns how many could not be opened, because their secret had changed before. */
async function sealSettings({ here, file }: Stores, oldSecret: string, newSecret: string) {
  const [before, after] = await Promise.all([createSealer(oldSecret), createSealer(newSecret)])
  const own = await here.select({ key: setting.key }).from(setting).where(isNull(setting.organizationId))
  await file.delete(setting).where(
    and(
      isNull(setting.organizationId),
      inArray(
        setting.key,
        own.map(({ key }) => key),
      ),
    ),
  )
  let lost = 0
  for (const { organizationId, key, value } of await file.select().from(setting)) {
    const row = and(
      eq(setting.key, key),
      organizationId ? eq(setting.organizationId, organizationId) : isNull(setting.organizationId),
    )
    const opened = await before.open(value).catch(() => null)
    if (opened === null) {
      await file.delete(setting).where(row)
      lost++
    } else
      await file
        .update(setting)
        .set({ value: await after.seal(opened) })
        .where(row)
  }
  return lost
}

type Target = {
  /** Nobody has an account here yet, so everyone in the file comes back as they were */
  isEmpty: boolean
  /** IDs of organizations and projects that are here already. They stay as they are, with everything in them. */
  existing: string[]
}

/**
 * Changes the rows of the file, which is up to date by now, so they fit in this installation.
 * Returns how many settings are lost.
 */
export async function adapt(
  context: Context,
  { postgres: file }: Scratch,
  { createdAt, secret }: ExportManifest,
  { isEmpty, existing }: Target,
) {
  const stores = { here: context.postgres, file }
  await endUnfinishedWork(file, new Date(createdAt))
  await file.delete(organization).where(inArray(organization.id, existing))
  await file.delete(project).where(inArray(project.id, existing))
  if (!isEmpty) {
    await joinAccounts(stores)
    // How long data is kept is up to the person who manages this installation
    await file.delete(retention)
  }
  await renameSlugs(stores)
  return sealSettings(stores, secret, (await context.auth.$context).secret)
}
