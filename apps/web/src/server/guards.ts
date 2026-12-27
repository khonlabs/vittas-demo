import { getIP } from '@better-auth/core/utils/ip'
import { type CurrentUser, isAtLeast, type OrganizationRole } from '@vittas/contracts'
import { Elysia } from 'elysia'
import type { Context } from './context'
import {
  AdminOnlyError,
  NotFoundError,
  OperatorOnlyError,
  OwnerOnlyError,
  TooManyAttemptsError,
} from './errors'
import { isWrite } from './origin'
import { memberOf, projectFor } from './queries/access'
import { isSetUp } from './queries/accounts'

export const problemOfSignIn = { detail: 'Sign in first' } as const

export async function currentUser(
  { auth }: Pick<Context, 'auth'>,
  headers: Headers,
): Promise<CurrentUser | null> {
  const session = await auth.api.getSession({ headers })
  if (!session) return null
  const { id, name, email, isOperator } = session.user
  return { id, name, email, isOperator }
}

function requireRole(role: OrganizationRole, needed: OrganizationRole) {
  if (!isAtLeast(role, needed)) throw needed === 'owner' ? new OwnerOnlyError() : new AdminOnlyError()
}

/** Checks that run before a handler. Routes declare them, such as `{ project: true }`, so handlers always get a verified value. */
export const guards = ({ auth, postgres }: Context) =>
  new Elysia({ name: 'guards' }).macro({
    /**
     * How often one address may do this in a minute, for what works without an account.
     * As with signing in, everyone shares one quota where the real IP is unknown.
     */
    atMost: (times: number) => {
      let minute = 0
      const counts = new Map<string, number>()
      return {
        beforeHandle({ request }) {
          const now = Math.floor(Date.now() / 60_000)
          if (now !== minute) counts.clear()
          minute = now
          const ip = getIP(request, auth.options) ?? ''
          const count = (counts.get(ip) ?? 0) + 1
          counts.set(ip, count)
          if (count > times) throw new TooManyAttemptsError()
        },
      }
    },
    /** Must be signed in. */
    user: {
      async derive({ request, status }) {
        const user = await currentUser({ auth }, request.headers)
        return user ? { user } : status(401, problemOfSignIn)
      },
    },
    /** Must be the person who installed Vittas. For settings that all organizations share. */
    operator: {
      async derive({ request, status }) {
        const user = await currentUser({ auth }, request.headers)
        if (!user) return status(401, problemOfSignIn)
        if (!user.isOperator) throw new OperatorOnlyError()
        return { user }
      },
    },
    /** Must be the person who installed Vittas. While nobody has an account yet, that is whoever opens it. */
    installer: {
      async derive({ request, status }) {
        if (!(await isSetUp(postgres))) return
        const user = await currentUser({ auth }, request.headers)
        if (!user) return status(401, problemOfSignIn)
        if (!user.isOperator) throw new OperatorOnlyError()
      },
    },
    /** `:organization` must be one the user is in, with at least the role that is needed. */
    organization: (needed: OrganizationRole) => ({
      async derive({ request, params, status }) {
        const user = await currentUser({ auth }, request.headers)
        if (!user) return status(401, problemOfSignIn)
        const { organization: id } = params as { organization: string }
        const membership = await memberOf(postgres, user.id, id)
        if (!membership) throw new NotFoundError()
        requireRole(membership.role, needed)
        return { user, organizationId: membership.organizationId, role: membership.role }
      },
    }),
    /**
     * `:project` must be the slug of a project in an organization the user is in. Outsiders get the same answer as for a project that doesn't exist.
     * Members can only read, so everything but a GET needs an admin without the route saying so. `'admin'` also keeps members from reading.
     */
    project: (access: true | 'admin') => ({
      async derive({ request, params, status }) {
        const user = await currentUser({ auth }, request.headers)
        if (!user) return status(401, problemOfSignIn)
        const found = await projectFor(postgres, user.id, (params as { project: string }).project)
        if (!found) throw new NotFoundError()
        if (access === 'admin' || isWrite(request)) requireRole(found.role, 'admin')
        return { user, ...found }
      },
    }),
  })
