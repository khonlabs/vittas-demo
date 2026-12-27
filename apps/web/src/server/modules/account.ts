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
  SignUpCodeSchema,
  SignUpInputSchema,
} from '@vittas/contracts'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { LinkExpiredError, WrongPasswordError } from '../errors'
import { currentUser, guards } from '../guards'
import { isSetUp, updateProfile } from '../queries/accounts'
import { acceptAs, acceptWithNewAccount, previewInvitation } from '../queries/invitations'
import { createPasswordReset, emailPasswordReset, passwordResetOf } from '../queries/password-reset'
import { signUp } from '../queries/sign-up'

/** Signing in, creating accounts and editing your own account. */
export const account = (context: Context) => {
  const { postgres, auth, settings, publicUrl, allowSignUp } = context
  /** Signs the user in directly, so they don't retype the password they just chose. */
  const signIn = ({ headers }: Request, body: { email: string; password: string }) =>
    auth.api.signInEmail({ body, headers, asResponse: true })

  return (
    new Elysia({ name: 'account' })
      .use(guards(context))
      .all('/auth/*', { parse: 'none', detail: { hide: true } }, ({ request }) => auth.handler(request))
      .get('/session', { response: SessionSchema }, async ({ request }) => {
        const [user, sender] = await Promise.all([
          currentUser(context, request.headers),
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
      .patch('/account', { user: true, body: ProfileInputSchema }, async ({ user, body, status }) => {
        await updateProfile(postgres, user.id, body)
        return status(204)
      })
      .post(
        '/account/password',
        { user: true, body: ChangePasswordInputSchema },
        async ({ request, body }) => {
          // Other signed-in devices need the new password. This one gets a new session in the response.
          const response = await auth.api.changePassword({
            body: { ...body, revokeOtherSessions: true },
            headers: request.headers,
            asResponse: true,
          })
          if (!response.ok) throw new WrongPasswordError()
          return response
        },
      )
  )
}
