import type { Database } from './client'
import { destination, organization, organizationMember } from './schema'

type NewOrganization = { name: string; ownerId: string }

/**
 * Nobody can reach an organization without an owner, so both are created together or not at all.
 * Alerts can go to everyone from the start, because that destination needs nothing but members.
 */
export const createOrganization = (db: Pick<Database, 'transaction'>, { name, ownerId }: NewOrganization) =>
  db.transaction(async (tx) => {
    const [created] = await tx.insert(organization).values({ name }).returning()
    const organizationId = created!.id
    await tx.insert(organizationMember).values({ organizationId, userId: ownerId, role: 'owner' })
    await tx.insert(destination).values({ organizationId, kind: 'everyone' })
    return created!
  })
