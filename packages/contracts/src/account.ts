import { z } from 'zod'

/** One account can be in several organizations. The role in each one is in `OrganizationSchema`. */
export const CurrentUserSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  /** The operator is the person who installed the system. They manage settings shared by every organization, but cannot see data of organizations they are not in. */
  isOperator: z.boolean(),
})
export type CurrentUser = z.infer<typeof CurrentUserSchema>

/** What the web app needs to know before deciding which page to open */
export const SessionSchema = z.object({
  /** There are no accounts yet. The first person to sign up becomes the operator. */
  needsSetup: z.boolean(),
  /** Whether anyone can create an account. If not, people need an invite link. */
  canSignUp: z.boolean(),
  /** Whether someone who forgot their password can ask for a link by email. If not, the operator makes one. */
  emailsPasswordResets: z.boolean(),
  user: CurrentUserSchema.nullable(),
})
export type Session = z.infer<typeof SessionSchema>

export const EmailSchema = z
  .email('Enter a valid email, such as dev@example.com')
  // No email service delivers to a longer one
  .max(254, 'The email is longer than 254 characters')
const UserNameSchema = z
  .string()
  .trim()
  .min(1, 'Enter the name your team should see')
  .max(80, 'The name is longer than 80 characters')

export const PASSWORD_LENGTH = { min: 10, max: 128 } as const
export const NewPasswordSchema = z
  .string()
  .min(PASSWORD_LENGTH.min, `The password needs at least ${PASSWORD_LENGTH.min} characters`)
  .max(PASSWORD_LENGTH.max, `The password is longer than ${PASSWORD_LENGTH.max} characters`)

export const SignInInputSchema = z.object({
  email: EmailSchema,
  password: z.string().min(1, 'Enter your password'),
})
export type SignInInput = z.infer<typeof SignInInputSchema>

export const NewAccountInputSchema = z.object({
  name: UserNameSchema,
  email: EmailSchema,
  password: NewPasswordSchema,
})
export type NewAccountInput = z.infer<typeof NewAccountInputSchema>

export const SIGN_UP_CODE_LENGTH = 6

/** `code` proves that people can read the email address. It is only needed where Vittas can send email, and a request without it sends one. */
export const SignUpInputSchema = NewAccountInputSchema.extend({
  code: z
    .string()
    .trim()
    .length(SIGN_UP_CODE_LENGTH, `The code has ${SIGN_UP_CODE_LENGTH} digits`)
    .optional(),
})
export type SignUpInput = z.infer<typeof SignUpInputSchema>

/** The account is not created yet. `sent` is false when the last code is so new that no other one was sent. */
export const SignUpCodeSchema = z.object({ sent: z.boolean() })
export type SignUpCode = z.infer<typeof SignUpCodeSchema>

export const ForgotPasswordInputSchema = NewAccountInputSchema.pick({ email: true })
export type ForgotPasswordInput = z.infer<typeof ForgotPasswordInputSchema>

export const ProfileInputSchema = NewAccountInputSchema.pick({ name: true, email: true }).extend({
  /** Only needed for another email */
  currentPassword: z.string().optional(),
})
export type ProfileInput = z.infer<typeof ProfileInputSchema>

export const ChangePasswordInputSchema = z.object({
  currentPassword: z.string().min(1, 'Enter your current password'),
  newPassword: NewPasswordSchema,
})
export type ChangePasswordInput = z.infer<typeof ChangePasswordInputSchema>

/** A link that someone who forgot their password gets by email or from the operator */
export const PasswordResetSchema = z.object({ name: z.string(), email: z.string() })
export type PasswordReset = z.infer<typeof PasswordResetSchema>

export const ResetPasswordInputSchema = z.object({ password: NewPasswordSchema })
export type ResetPasswordInput = z.infer<typeof ResetPasswordInputSchema>

/** `token` is returned once, on creation, and the database keeps only its hash. The web app turns it into a link. */
export const PasswordResetLinkSchema = z.object({ token: z.string(), expiresAt: z.number() })
export type PasswordResetLink = z.infer<typeof PasswordResetLinkSchema>
