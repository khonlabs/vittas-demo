import type { OrganizationRole } from '@vitthas/contracts'

/** Roles in an organization. `can` continues the sentence "… can". */
export const ROLES: Record<OrganizationRole, { label: string; can: string }> = {
  member: { label: 'Member', can: 'see every project, but not change anything' },
  admin: { label: 'Admin', can: 'manage projects, settings and people' },
  owner: { label: 'Owner', can: 'do everything, including delete the organization' },
}
