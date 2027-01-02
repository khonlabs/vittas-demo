import type { InstallationManifest, OrganizationManifest } from '@vittas/contracts'
import { schema } from '@vittas/postgres'
import { createSealer } from '@vittas/runtime'
import { and, eq, inArray, isNotNull, isNull, ne, notExists, or, sql } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import type { Context } from '../context'
import { checkRows } from './check-rows'
import type { Scratch } from './scratch'
import { columnsTo, COPIED_TABLES } from './tables'

const {
  account,
  alertIncident,
  alertIssue,
  alertRule,
  chatQuestion,
  delivery,
  destination,
  issueExplanation,
  organization,
  organizationMember,
  project,
  retention,
  setting,
  uptimeCheck,
  usageLimit,
  user,
} = schema

type Stores = { here: Context['postgres']; file: Scratch['postgres'] }

/** What was going on during the export is over by now. Without this, an import would send messages about it. */
async function endUnfinishedWork(file: Scratch['postgres'], exportedAt: Date) {
  await file
    .update(delivery)
    .set({ status: 'failed', lastError: 'Vittas was exported before it could send this.' })
    .where(eq(delivery.status, 'pending'))
  await file
    .update(alertIncident)
    .set({ endedAt: sql`greatest(${alertIncident.startedAt}, ${exportedAt.toISOString()}::timestamptz)` })
    .where(isNull(alertIncident.endedAt))
  await file.delete(alertIssue).where(isNull(alertIssue.noticeId))
  await file.update(alertRule).set({ watchingSince: new Date() })
  // Nobody knows if an address that was down stayed down. The first check starts a new outage if it still is.
  await file.update(uptimeCheck).set({ downSince: null })
  await file.delete(issueExplanation).where(eq(issueExplanation.status, 'pending'))
  await file.delete(chatQuestion).where(eq(chatQuestion.status, 'pending'))
}

/** Makes everything that points to one row of `other` point to another row of it */
async function pointTo(
  file: Scratch['postgres'],
  other: PgTable,
  { from, to }: { from: string; to: string },
) {
  for (const table of COPIED_TABLES)
    for (const column of columnsTo(table, other))
      await file.execute(
        sql`update ${table} set ${sql.identifier(column.name)} = ${to} where ${column} = ${from}`,
      )
}

async function replaceUser(file: Scratch['postgres'], from: string, to: string) {
  await file
    .update(user)
    .set({ email: `${from}@replaced` })
    .where(eq(user.id, from))
  await file.insert(user).values({ id: to, name: '', email: `${to}@replaced` })
  await pointTo(file, user, { from, to })
  await file.delete(user).where(eq(user.id, from))
}

/**
 * Accounts are the same when their email is, or their ID when the email was changed after the export.
 * The one that is here keeps its name, email and password, and joins the organizations of the file.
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
      or(
        inArray(
          user.email,
          accounts.map(({ email }) => email),
        ),
        inArray(
          user.id,
          accounts.map(({ id }) => id),
        ),
      ),
    )
  for (const { id, email } of known) {
    const old = accounts.find((candidate) => candidate.email === email)?.id ?? id
    if (old !== id) await replaceUser(file, old, id)
    await file.delete(account).where(eq(account.userId, id))
  }
}

/** A slug is part of every link, so only one that is taken here, or was before, gets a number */
async function renameSlugs({ here, file }: Stores) {
  const [taken, projects] = await Promise.all([
    here.select({ slug: project.slug, formerSlugs: project.formerSlugs }).from(project),
    file.select({ id: project.id, slug: project.slug }).from(project),
  ])
  const conflicts = new Set(taken.flatMap(({ slug, formerSlugs }) => [slug, ...(formerSlugs ?? [])]))
  const used = new Set([...conflicts, ...projects.map(({ slug }) => slug)])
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
  existing: { organizations: string[]; projects: string[] }
}

/**
 * Changes the rows of a whole installation, which are up to date by now, so they fit in this one.
 * Returns how many settings are lost.
 */
export async function adaptInstallation(
  context: Context,
  { postgres: file }: Scratch,
  { createdAt, secret }: InstallationManifest,
  { isEmpty, existing }: Target,
) {
  const stores = { here: context.postgres, file }
  await endUnfinishedWork(file, new Date(createdAt))
  await file.delete(organization).where(inArray(organization.id, existing.organizations))
  await file.delete(project).where(inArray(project.id, existing.projects))
  if (!isEmpty) {
    await joinAccounts(stores)
    // How long data is kept is up to the person who manages this installation
    await file.delete(retention)
  }
  await renameSlugs(stores)
  return sealSettings(stores, secret, (await context.auth.$context).secret)
}

type Destination = typeof destination.$inferSelect

/** Without `to`, it gets a new ID */
async function replaceDestination(
  file: Scratch['postgres'],
  { id: from, ...values }: Destination,
  to?: string,
) {
  // An organization has only one for everyone, so the old one makes room
  await file.update(destination).set({ kind: 'email' }).where(eq(destination.id, from))
  const [added] = await file
    .insert(destination)
    .values({ ...values, id: to })
    .returning()
  await pointTo(file, destination, { from, to: added!.id })
  await file.delete(destination).where(eq(destination.id, from))
  return added!
}

/** A place that the organization has already is the same one, and any other is added to it */
async function mergeDestinations({ here, file }: Stores, organizationId: string) {
  // The old IDs can still be in use here
  const added: Destination[] = []
  for (const row of await file.select().from(destination)) added.push(await replaceDestination(file, row))
  for (const own of await here.query.destination.findMany({ where: { organizationId } })) {
    const same = added.find(({ kind, target }) => kind === own.kind && target === own.target)
    if (same) await replaceDestination(file, same, own.id)
  }
}

/** Changes the rows of one organization, which are up to date by now, so they fit in one that is here */
export async function adaptOrganization(
  { postgres: here }: Context,
  { postgres: file }: Scratch,
  { createdAt, contents }: OrganizationManifest,
  { organizationId, existing }: { organizationId: string; existing: string[] },
) {
  const stores = { here, file }
  // PostgreSQL made sure that rows only point to rows of the same file. With one organization left, all of them come along,
  // so none can lead to a row that someone else has here under the same ID.
  await file.delete(organization).where(ne(organization.id, contents.organizations[0]!.id))
  await checkRows(file)
  await endUnfinishedWork(file, new Date(createdAt))
  await file.delete(project).where(inArray(project.id, existing))
  // Sample data is never in such a file, and the worker would write new telemetry into it
  await file.delete(project).where(isNotNull(project.sample))
  // A rule for all projects can still be here when its projects are not
  const rules = await file.select({ id: alertRule.id }).from(alertRule)
  const known = await here
    .select({ id: alertRule.id })
    .from(alertRule)
    .where(
      inArray(
        alertRule.id,
        rules.map(({ id }) => id),
      ),
    )
  await file.delete(alertRule).where(
    inArray(
      alertRule.id,
      known.map(({ id }) => id),
    ),
  )
  if (await here.query.usageLimit.findFirst({ where: { organizationId } })) await file.delete(usageLimit)
  await mergeDestinations(stores, organizationId)
  await renameSlugs(stores)
}
