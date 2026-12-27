import type { Database } from './client'

/**
 * Whether the person who installed Vittas owns this organization. Only then may it use addresses in the private network of the server.
 * Everyone else may be a stranger who signed up.
 */
export const ownedByOperator = async (db: Pick<Database, 'query'>, organizationId: string) =>
  (await db.query.organizationMember.findFirst({
    where: { organizationId, role: 'owner', user: { isOperator: true } },
    columns: { userId: true },
  })) !== undefined
