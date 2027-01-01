import { getIP } from '@better-auth/core/utils/ip'
import { type CurrentUser, isAtLeast, type OrganizationRole } from '@vittas/contracts'
import { Elysia, type HTTPHeaders } from 'elysia'
import type { Context } from './context'
import {
  AdminOnlyError,
  NotFoundError,
  OperatorOnlyError,
  OwnerOnlyError,
  TooManyAttemptsError,
} from './errors'
import { createLimit } from './limit'
import { isWrite } from './origin'
import { memberOf, projectFor } from './queries/access'
import { isSetUp } from './queries/accounts'

const MINUTE = 60_000

export const problemOfSignIn = {
  detail: 'You are signed out. Sign in again in another tab, then try once more.',
} as const

type Answering = { request: Request; set: { headers: HTTPHeaders } }

/** Who is signed in. Once a day this makes the session longer, so nobody who uses Vittas has to sign in again. */
export async function currentUser(
  { auth }: Pick<Context, 'auth'>,
  { request, set }: Answering,
): Promise<CurrentUser | null> {
  const { response: session, headers } = await auth.api.getSession({
    headers: request.headers,
    returnHeaders: true,
  })
  if (!session) return null
  const cookies = headers.getSetCookie()
  if (cookies.length > 0) set.headers['set-cookie'] = cookies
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
     * How often one address may do this in a minute, for what works without an account, sends messages or checks a password.
     * A whole IPv6 network counts as one address, because a single person usually has all of it.
     */
    atMost: (times: number) => {
      const waitFor = createLimit(times, MINUTE)
      return {
        beforeHandle({ request }) {
          const waitMs = waitFor(getIP(request, auth.options) ?? '')
          if (waitMs > 0) throw new TooManyAttemptsError(waitMs)
        },
      }
    },
    /** Must be signed in. */
    user: {
      async derive({ request, set, status }) {
        const user = await currentUser({ auth }, { request, set })
        return user ? { user } : status(401, problemOfSignIn)
      },
    },
    /** Must be the person who installed Vittas. For settings that all organizations share. */
    operator: {
      async derive({ request, set, status }) {
        const user = await currentUser({ auth }, { request, set })
        if (!user) return status(401, problemOfSignIn)
        if (!user.isOperator) throw new OperatorOnlyError()
        return { user }
      },
    },
    /** Must be the person who installed Vittas. While nobody has an account yet, that is whoever opens it, and `installer` is null. */
    installer: {
      async derive({ request, set, status }) {
        const isOpen = !(await isSetUp(postgres))
        const installer = isOpen ? null : await currentUser({ auth }, { request, set })
        if (!isOpen && !installer) return status(401, problemOfSignIn)
        if (installer && !installer.isOperator) throw new OperatorOnlyError()
        return { installer }
      },
    },
    /** `:organization` must be one the user is in, with at least the role that is needed. */
    organization: (needed: OrganizationRole) => ({
      async derive({ request, set, params, status }) {
        const user = await currentUser({ auth }, { request, set })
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
      async derive({ request, set, params, status }) {
        const user = await currentUser({ auth }, { request, set })
        if (!user) return status(401, problemOfSignIn)
        const found = await projectFor(postgres, user.id, (params as { project: string }).project)
        if (!found) throw new NotFoundError()
        if (access === 'admin' || isWrite(request)) requireRole(found.role, 'admin')
        return { user, ...found }
      },
    }),
  })
