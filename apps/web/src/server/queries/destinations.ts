import type { Destination, DestinationInput, Destinations } from '@vittas/contracts'
import { type Database, schema } from '@vittas/postgres'
import { and, eq, inArray } from 'drizzle-orm'
import { DestinationGoneError, DestinationNeededError, DestinationTakenError, NotFoundError } from '../errors'
import type { Transaction } from './accounts'

const { delivery, destination, organization } = schema

type Saved = typeof destination.$inferSelect
export type NamedDestination = Pick<Saved, 'kind' | 'name' | 'target'> & { organization: { name: string } }

export const nameOf = ({ kind, name, target, organization: { name: team } }: NamedDestination) =>
  kind === 'everyone' ? `Everyone in ${team}` : (name ?? target!)

export const toDestination = (saved: NamedDestination & Pick<Saved, 'id'>): Destination => ({
  id: saved.id,
  kind: saved.kind,
  name: nameOf(saved),
})

/** What a query has to load to name a destination. */
export const WITH_NAME = { with: { organization: { columns: { name: true } } } } as const

/** Every destination of an organization with what uses it, everyone first. */
export async function listDestinations(
  db: Database,
  organizationId: string,
): Promise<Pick<Destinations, 'destinations' | 'people'>> {
  const [rows, members] = await Promise.all([
    db.query.destination.findMany({
      where: { organizationId },
      orderBy: { kind: 'asc', createdAt: 'asc' },
      with: {
        ...WITH_NAME.with,
        rules: {
          columns: { id: true, name: true },
          orderBy: { createdAt: 'asc' },
          with: { project: { columns: { name: true } } },
        },
        usageLimits: { columns: { organizationId: true } },
      },
    }),
    db.query.organizationMember.findMany({ where: { organizationId }, columns: { alertEmails: true } }),
  ])
  return {
    destinations: rows.map((row) => ({
      ...toDestination(row),
      target: row.target,
      rules: row.rules.map(({ id, name, project }) => ({ id, name, project: project?.name ?? null })),
      usageLimit: row.usageLimits.length > 0,
    })),
    people: { total: members.length, reached: members.filter(({ alertEmails }) => alertEmails).length },
  }
}

const valuesOf = ({ kind, name, target }: DestinationInput) => ({
  name: kind === 'webhook' ? name : null,
  target,
})

/**
 * A rule that sends to the same place twice only annoys people there.
 * Locks the row of the organization, so adding the same address twice at once doesn't work either.
 */
async function checkNew(tx: Transaction, organizationId: string, target: string, id?: string) {
  await tx.select().from(organization).where(eq(organization.id, organizationId)).for('update')
  const taken = await tx.query.destination.findFirst({
    where: { organizationId, target, ...(id && { id: { ne: id } }) },
  })
  if (taken) throw new DestinationTakenError()
}

export const addDestination = (
  db: Database,
  { organizationId, userId }: { organizationId: string; userId: string },
  input: DestinationInput,
): Promise<Destination> =>
  db.transaction(async (tx) => {
    await checkNew(tx, organizationId, input.target)
    const [created] = await tx
      .insert(destination)
      .values({ organizationId, createdBy: userId, kind: input.kind, ...valuesOf(input) })
      .returning()
    // Only the name of everyone needs the organization, and nobody adds that one
    return toDestination({ ...created!, organization: { name: '' } })
  })

/** Changes where a destination leads, for everything that sends there. */
export const updateDestination = (
  db: Database,
  organizationId: string,
  id: string,
  input: DestinationInput,
) =>
  db.transaction(async (tx) => {
    await checkNew(tx, organizationId, input.target, id)
    const isThis = and(
      eq(destination.id, id),
      eq(destination.organizationId, organizationId),
      eq(destination.kind, input.kind),
    )
    const [saved] = await tx.select().from(destination).where(isThis).for('update')
    if (!saved) throw new NotFoundError()
    await tx.update(destination).set(valuesOf(input)).where(isThis)
    // People usually change the address because messages didn't arrive, so don't wait for the next attempt
    if (saved.target !== input.target)
      await tx
        .update(delivery)
        .set({ attempts: 0, nextAttemptAt: new Date(), lastError: null })
        .where(and(eq(delivery.destinationId, id), eq(delivery.status, 'pending')))
  })

/**
 * Deletes a destination, unless a rule or the monthly limit would have nowhere left to send. Nobody would notice that until something breaks.
 * Locks the row of the organization, so deleting two destinations at once can't leave a rule without any.
 */
export const deleteDestination = (db: Database, organizationId: string, id: string) =>
  db.transaction(async (tx) => {
    await tx.select().from(organization).where(eq(organization.id, organizationId)).for('update')
    const found = await tx.query.destination.findFirst({
      where: { id, organizationId, kind: { ne: 'everyone' } },
      with: {
        rules: { columns: { name: true }, with: { destinations: { columns: { id: true } } } },
        usageLimits: { columns: {}, with: { destinations: { columns: { id: true } } } },
      },
    })
    if (!found) throw new NotFoundError()
    const isOnly = ({ destinations }: { destinations: unknown[] }) => destinations.length === 1
    const stranded = [
      ...found.rules.filter(isOnly).map((rule) => `The rule "${rule.name}"`),
      ...found.usageLimits.filter(isOnly).map(() => 'The monthly limit'),
    ]
    if (stranded.length > 0) throw new DestinationNeededError(stranded)
    await tx.delete(destination).where(eq(destination.id, id))
  })

/** Checks that people only choose destinations of their own organization, and keeps those from being deleted meanwhile. */
export async function checkDestinations(tx: Transaction, organizationId: string, ids: string[]) {
  if (ids.length === 0) return
  const found = await tx
    .select({ id: destination.id })
    .from(destination)
    .where(and(eq(destination.organizationId, organizationId), inArray(destination.id, ids)))
    .for('key share')
  if (found.length < new Set(ids).size) throw new DestinationGoneError()
}
