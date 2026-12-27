import {
  CreatedOrganizationSchema,
  CreatedProjectSchema,
  CreatedSampleSchema,
  CreateProjectInputSchema,
  InvitationSchema,
  InviteInputSchema,
  isAtLeast,
  MemberSchema,
  MembershipInputSchema,
  OrganizationInputSchema,
  OrganizationSchema,
  ProjectSummarySchema,
  SAMPLE_PROJECT,
  ScopeQuerySchema,
  UpdateMemberInputSchema,
} from '@vitthas/contracts'
import { createOrganization, createProject, recreateSampleProject, schema } from '@vitthas/postgres'
import { and, eq } from 'drizzle-orm'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { AdminOnlyError } from '../errors'
import { guards } from '../guards'
import { invite, listInvitations, revokeInvitation } from '../queries/invitations'
import { listMembers, listOrganizations, removeMember, setMemberRole } from '../queries/organizations'
import { summariesOfProjects } from '../queries/summaries'
import { toApiKey } from './connection'

const { organization, organizationMember } = schema

const MemberParamsSchema = z.object({ organization: z.string(), member: z.uuid() })
const InvitationParamsSchema = z.object({ organization: z.string(), invitation: z.uuid() })

/** Organizations, members, invitations and what is created under an organization. */
export const organizations = (context: Context) => {
  const { postgres } = context
  return (
    new Elysia({ name: 'organizations', prefix: '/organizations' })
      .use(guards(context))
      .get('/', { user: true, response: z.array(OrganizationSchema) }, ({ user }) =>
        listOrganizations(postgres, user.id),
      )
      .post(
        '/',
        { user: true, body: OrganizationInputSchema, response: CreatedOrganizationSchema },
        async ({ body, user }) => {
          const { id } = await createOrganization(postgres, { name: body.name, ownerId: user.id })
          return { id }
        },
      )
      .patch(
        '/:organization',
        { organization: 'admin', body: OrganizationInputSchema },
        async ({ organizationId, body, status }) => {
          await postgres.update(organization).set(body).where(eq(organization.id, organizationId))
          return status(204)
        },
      )
      .delete('/:organization', { organization: 'owner' }, async ({ organizationId, status }) => {
        await postgres.delete(organization).where(eq(organization.id, organizationId))
        return status(204)
      })

      // Everyone decides this for themselves, so it is the one change that members make
      .patch(
        '/:organization/membership',
        { organization: 'member', body: MembershipInputSchema },
        async ({ organizationId, user, body, status }) => {
          await postgres
            .update(organizationMember)
            .set(body)
            .where(
              and(
                eq(organizationMember.organizationId, organizationId),
                eq(organizationMember.userId, user.id),
              ),
            )
          return status(204)
        },
      )
      .get(
        '/:organization/members',
        { organization: 'member', response: z.array(MemberSchema) },
        ({ organizationId }) => listMembers(postgres, organizationId),
      )
      .patch(
        '/:organization/members/:member',
        { organization: 'admin', params: MemberParamsSchema, body: UpdateMemberInputSchema },
        async ({ organizationId, role, params, body, status }) => {
          await setMemberRole(postgres, { organizationId, userId: params.member, by: role }, body.role)
          return status(204)
        },
      )
      .delete(
        '/:organization/members/:member',
        { organization: 'member', params: MemberParamsSchema },
        async ({ organizationId, role, user, params, status }) => {
          // Everyone can leave, but members can't remove others
          if (params.member !== user.id && !isAtLeast(role, 'admin')) throw new AdminOnlyError()
          await removeMember(postgres, { organizationId, userId: params.member, by: role })
          return status(204)
        },
      )

      .get(
        '/:organization/invitations',
        { organization: 'admin', response: z.array(InvitationSchema) },
        ({ organizationId, role }) => listInvitations(context, { organizationId, by: role }),
      )
      .post(
        '/:organization/invitations',
        { organization: 'admin', body: InviteInputSchema, response: InvitationSchema },
        ({ organizationId, role, body, user }) =>
          invite(context, { organizationId, by: role }, { ...body, createdBy: user.id }),
      )
      .delete(
        '/:organization/invitations/:invitation',
        { organization: 'admin', params: InvitationParamsSchema },
        async ({ organizationId, role, params, status }) => {
          await revokeInvitation(postgres, { organizationId, by: role }, params.invitation)
          return status(204)
        },
      )

      .post(
        '/:organization/projects',
        { organization: 'admin', body: CreateProjectInputSchema, response: CreatedProjectSchema },
        async ({ organizationId, body, user }) => {
          const { project, apiKey } = await createProject(postgres, {
            organizationId,
            name: body.name,
            createdBy: user.id,
          })
          return {
            slug: project.slug,
            name: project.name,
            apiKey: { ...toApiKey(apiKey), secret: apiKey.secret },
          }
        },
      )
      .post(
        '/:organization/sample-project',
        { organization: 'admin', response: CreatedSampleSchema },
        async ({ organizationId }) => {
          const { project } = await recreateSampleProject(postgres, {
            organizationId,
            name: SAMPLE_PROJECT,
            sample: 'preparing',
          })
          return { slug: project.slug }
        },
      )
      .get(
        '/:organization/summaries',
        {
          organization: 'member',
          query: ScopeQuerySchema.pick({ range: true }),
          response: z.array(ProjectSummarySchema),
        },
        ({ organizationId, query }) => summariesOfProjects(context, organizationId, query.range),
      )
  )
}
