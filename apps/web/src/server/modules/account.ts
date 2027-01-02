import {
  AcceptInvitationInputSchema,
  ChangePasswordInputSchema,
  EmailSetting,
  ForgotPasswordInputSchema,
  InvitationPreviewSchema,
  PasswordResetLinkSchema,
  PasswordResetSchema,
  ProfileInputSchema,
  ResetPasswordInputSchema,
  SessionSchema,
  SignInInputSchema,
  SignUpCodeSchema,
  SignUpInputSchema,
} from '@vittas/contracts'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { LinkExpiredError, NotFoundError, TooManyAttemptsError, WrongPasswordError } from '../errors'
import { currentUser, guards } from '../guards'
import { createLimit } from '../limit'
import { isSetUp, updateProfile } from '../queries/accounts'
import { acceptAs, acceptWithNewAccount, previewInvitation } from '../queries/invitations'
import {
  createPasswordReset,
  emailPasswordReset,
  endPasswordResets,
  passwordResetOf,
} from '../queries/password-reset'
import { signUp } from '../queries/sign-up'

const HOUR = 60 * 60_000

/** What browsers and AI assistants call. Better Auth has many more, which would go around the rules of the routes below. */
const AUTH_ROUTES = new Set([
  'sign-out',
  'jwks',
  'oauth2/authorize',
  'oauth2/token',
  'oauth2/register',
  'oauth2/revoke',
  'oauth2/introspect',
  // Where a request to connect ends that is too broken to send back to the assistant
  'error',
])

/** Signing in, creating accounts and editing your own account. */
export const account = (context: Context) => {
  const { postgres, auth, settings, publicUrl, allowSignUp } = context
  /**
   * Someone with many addresses could go on guessing one password. This also stops its owner for the rest of the hour,
   * who still gets in with a link for a new password, because that doesn't come through here.
   */
  const waitForAccount = createLimit(100, HOUR)
  /** Signs the user in directly, so they don't retype the password they just chose. */
  const signIn = ({ headers }: Request, body: { email: string; password: string }) =>
    auth.api.signInEmail({ body, headers, asResponse: true })
  /** Whether it is the password of whoever is signed in */
  const isPassword = async ({ headers }: Request, password = '') =>
    (await auth.api.verifyPassword({ body: { password }, headers, asResponse: true })).ok

  return (
    new Elysia({ name: 'account' })
      .use(guards(context))
      .all('/auth/*', { parse: 'none', detail: { hide: true } }, ({ request, params }) => {
        if (!AUTH_ROUTES.has(params['*'])) throw new NotFoundError()
        return auth.handler(request)
      })
      .post('/auth/sign-in/email', { atMost: 20, body: SignInInputSchema }, ({ request, body }) => {
        const waitMs = waitForAccount(body.email.toLowerCase())
        if (waitMs > 0) throw new TooManyAttemptsError(waitMs)
        return signIn(request, body)
      })
      .get('/session', { response: SessionSchema }, async ({ request, set }) => {
        const [user, sender] = await Promise.all([
          currentUser(context, { request, set }),
          settings.read(EmailSetting),
        ])
        const needsSetup = !user && !(await isSetUp(postgres))
        return {
          user,
          needsSetup,
          canSignUp: needsSetup || allowSignUp,
          emailsPasswordResets: sender !== null && publicUrl !== undefined,
        }
      })
      .post(
        '/sign-up',
        { atMost: 20, body: SignUpInputSchema, response: { 202: SignUpCodeSchema } },
        async ({ request, body, status }) => {
          const code = await signUp(context, body)
          return code ? status(202, code) : signIn(request, body)
        },
      )
      .get('/invitations/:token', { response: InvitationPreviewSchema }, ({ params }) =>
        previewInvitation(context, params.token),
      )
      .post(
        '/invitations/:token/accept',
        { body: AcceptInvitationInputSchema },
        async ({ request, params, body }) => {
          const email = await acceptWithNewAccount(context, params.token, body)
          return signIn(request, { email, password: body.password })
        },
      )
      .post('/invitations/:token/join', { user: true }, async ({ params, user, status }) => {
        await acceptAs(context, params.token, user)
        return status(204)
      })
      // A password opens every organization that person is in, so the owners and admins of one organization can't reset it
      .post(
        '/users/:user/password-reset',
        { operator: true, params: z.object({ user: z.uuid() }), response: PasswordResetLinkSchema },
        ({ params }) => createPasswordReset(context, { id: params.user }),
      )
      // Says the same whether the account exists or not
      .post(
        '/password-resets',
        { atMost: 10, body: ForgotPasswordInputSchema },
        async ({ body: { email }, status }) => {
          await emailPasswordReset(context, email)
          return status(204)
        },
      )
      .get('/password-resets/:token', { response: PasswordResetSchema }, ({ params }) =>
        passwordResetOf(context, params.token),
      )
      .post(
        '/password-resets/:token',
        { body: ResetPasswordInputSchema },
        async ({ request, params: { token }, body: { password } }) => {
          const { email } = await passwordResetOf(context, token)
          const reset = await auth.api.resetPassword({
            body: { token, newPassword: password },
            asResponse: true,
          })
          // Someone else used the same link a split second earlier
          if (!reset.ok) throw new LinkExpiredError()
          return signIn(request, { email, password })
        },
      )
      .patch(
        '/account',
        { user: true, atMost: 20, body: ProfileInputSchema },
        async ({ request, user, body: { name, currentPassword, ...body }, status }) => {
          const email = body.email.toLowerCase()
          // Links to reset the password go to the email. So whoever only finds an open browser must not change it.
          if (email !== user.email && !(await isPassword(request, currentPassword)))
            throw new WrongPasswordError()
          await updateProfile(postgres, user, { name, email })
          return status(204)
        },
      )
      .post(
        '/account/password',
        { user: true, atMost: 20, body: ChangePasswordInputSchema },
        async ({ request, set, user, body, status }) => {
          // Other signed-in devices need the new password. This one gets a new session.
          const response = await auth.api.changePassword({
            body: { ...body, revokeOtherSessions: true },
            headers: request.headers,
            asResponse: true,
          })
          if (!response.ok) throw new WrongPasswordError()
          await endPasswordResets(postgres, user.id)
          set.headers['set-cookie'] = response.headers.getSetCookie()
          return status(204)
        },
      )
  )
}
