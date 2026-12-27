import { z } from 'zod'
import { CurrentUserSchema, NewAccountInputSchema } from './account'

/**
 * From the role that can do the most to the one that can do the least.
 * Members only look. Admins also change projects, settings and people. Only owners delete the organization and manage other owners.
 */
export const OrganizationRoleSchema = z.enum(['owner', 'admin', 'member'])
export type OrganizationRole = z.infer<typeof OrganizationRoleSchema>

const ROLES = OrganizationRoleSchema.options

/** Whether a role can do everything that `needed` can. */
export const isAtLeast = (role: OrganizationRole, needed: OrganizationRole) =>
  ROLES.indexOf(role) <= ROLES.indexOf(needed)

/** The roles someone can give, change and take away. Nobody manages a role above their own. */
export const rolesManagedBy = (role: OrganizationRole) =>
  isAtLeast(role, 'admin') ? ROLES.filter((other) => isAtLeast(role, other)) : []

export const OrganizationSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** The role of the person asking */
  role: OrganizationRoleSchema,
  /** Whether the person asking gets the alerts that go to everyone */
  alertEmails: z.boolean(),
})
export type Organization = z.infer<typeof OrganizationSchema>

export const OrganizationInputSchema = z.object({
  name: z.string().trim().min(1, 'Name the organization').max(60, 'The name is longer than 60 characters'),
})
export type OrganizationInput = z.infer<typeof OrganizationInputSchema>

export const CreatedOrganizationSchema = OrganizationSchema.pick({ id: true })

/** The first account comes with the first organization, so it can create a project right away */
export const SetupInputSchema = NewAccountInputSchema.extend({
  organization: OrganizationInputSchema.shape.name,
})
export type SetupInput = z.infer<typeof SetupInputSchema>

export const MemberSchema = CurrentUserSchema.omit({ isOperator: true }).extend({
  role: OrganizationRoleSchema,
  joinedAt: z.number(),
})
export type Member = z.infer<typeof MemberSchema>

/** What people decide about their own membership, whatever their role is */
export const MembershipInputSchema = OrganizationSchema.pick({ alertEmails: true })
export type MembershipInput = z.infer<typeof MembershipInputSchema>

export const UpdateMemberInputSchema = z.object({ role: OrganizationRoleSchema })

export const InviteInputSchema = z.object({
  email: NewAccountInputSchema.shape.email,
  role: OrganizationRoleSchema,
})
export type InviteInput = z.infer<typeof InviteInputSchema>

/** An invite nobody has used yet. `token` is in the link that the person inviting copies and sends, and can be copied again until it expires. */
export const InvitationSchema = InviteInputSchema.extend({
  id: z.string(),
  token: z.string(),
  expiresAt: z.number(),
})
export type Invitation = z.infer<typeof InvitationSchema>

/** What someone sees when they open an invite link, before joining */
export const InvitationPreviewSchema = InviteInputSchema.extend({
  organization: OrganizationSchema.pick({ id: true, name: true }),
  invitedBy: z.string().nullable(),
  /** This email already has an account, so sign in instead of creating one */
  hasAccount: z.boolean(),
})
export type InvitationPreview = z.infer<typeof InvitationPreviewSchema>

/** The email comes from the invite, so a leaked link cannot create an account for another email */
export const AcceptInvitationInputSchema = NewAccountInputSchema.omit({ email: true })
export type AcceptInvitationInput = z.infer<typeof AcceptInvitationInputSchema>
