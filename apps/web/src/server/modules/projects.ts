import {
  MoveProjectInputSchema,
  ProjectActivitySchema,
  ProjectSchema,
  RenameProjectInputSchema,
} from '@vitthas/contracts'
import { schema } from '@vitthas/postgres'
import { eq } from 'drizzle-orm'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { guards } from '../guards'
import { activityOf } from '../queries/catalog'
import { listProjects, moveProject } from '../queries/projects'

export const projects = (context: Context) =>
  new Elysia({ name: 'projects', prefix: '/projects' })
    .use(guards(context))
    /** The projects of every organization the user is in. */
    .get('/', { user: true, response: z.array(ProjectSchema) }, ({ user }) => listProjects(context, user.id))
    .get('/:project/activity', { project: true, response: ProjectActivitySchema }, ({ project }) =>
      activityOf(context.clickhouse, project.id),
    )
    .patch(
      '/:project',
      { project: true, body: RenameProjectInputSchema },
      async ({ project, body, status }) => {
        await context.postgres.update(schema.project).set(body).where(eq(schema.project.id, project.id))
        return status(204)
      },
    )
    .post(
      '/:project/move',
      { project: true, body: MoveProjectInputSchema },
      async ({ project, user, body, status }) => {
        await moveProject(context.postgres, project, { to: body.organizationId, by: user.id })
        return status(204)
      },
    )
    .delete('/:project', { project: true }, async ({ project, status }) => {
      await context.postgres.delete(schema.project).where(eq(schema.project.id, project.id))
      return status(204)
    })
