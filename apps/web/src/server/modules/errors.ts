import {
  ErrorDetailSchema,
  ErrorGroupSchema,
  ScopeQuerySchema,
  UpdateIssueStatusInputSchema,
} from '@vittas/contracts'
import { schema } from '@vittas/postgres'
import { inArray } from 'drizzle-orm'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { IssueNotSavedError, NotFoundError } from '../errors'
import { guards } from '../guards'
import { errorDetailOf, listErrors } from '../queries/errors'
import { issueOfError, setIssueStatus } from '../queries/issues'

const { issue } = schema

export const errors = (context: Context) =>
  new Elysia({ name: 'errors', prefix: '/projects/:project/errors' })
    .use(guards(context))
    .get(
      '/',
      { project: true, query: ScopeQuerySchema.omit({ range: true }), response: z.array(ErrorGroupSchema) },
      ({ project, query }) => listErrors(context, project.id, query),
    )
    .get('/:fingerprint', { project: true, response: ErrorDetailSchema }, async ({ project, params }) => {
      const detail = await errorDetailOf(context, project.id, params.fingerprint)
      if (!detail) throw new NotFoundError()
      return detail
    })
    .patch(
      '/:fingerprint',
      { project: true, body: UpdateIssueStatusInputSchema },
      async ({ project, params, body, user, status }) => {
        const which = inArray(issue.id, issueOfError(context.postgres, project.id, params.fingerprint))
        const change = { status: body.status, userId: user.id }
        if (!(await setIssueStatus(context.postgres, project.id, which, change)))
          throw new IssueNotSavedError()
        return status(204)
      },
    )
