import { z } from 'zod'

const from = z.string().trim().pipe(z.email('Enter a valid email, such as alerts@example.com'))

const SmtpSettingsSchema = z.object({
  provider: z.literal('smtp'),
  host: z.string().trim().min(1, 'Enter the server address, such as smtp.example.com').max(253),
  /** 465 encrypts from the start. Other ports switch to encryption after connecting (STARTTLS). */
  port: z
    .number({ error: 'Enter the port as a number' })
    .int()
    .min(1, 'The port must be between 1 and 65535')
    .max(65535, 'The port must be between 1 and 65535'),
  /** Empty when the server needs no sign in */
  username: z.string().trim(),
  password: z.string(),
  from,
})
export type SmtpSettings = z.infer<typeof SmtpSettingsSchema>

const apiKey = z.string().trim().max(500)

/** Fields the body of a custom request can hold, written as {{to}} */
export const EMAIL_FIELDS = ['from', 'to', 'subject', 'text', 'html', 'id'] as const
export type EmailField = (typeof EMAIL_FIELDS)[number]

const PLACEHOLDER = /\{\{\s*(\w+)\s*\}\}/g

const fieldsIn = (body: string) => [...body.matchAll(PLACEHOLDER)].map(([, name]) => name!)

const isJson = (text: string) => {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

/** Fills in the strings of the parsed JSON, so no value can break out of its quotes */
export const fillEmailBody = (body: string, values: Record<EmailField, string>): unknown =>
  JSON.parse(body, (_key, value) =>
    typeof value === 'string'
      ? value.replace(PLACEHOLDER, (_placeholder, name: EmailField) => values[name])
      : value,
  )

const CustomHeaderSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(/^[\w!#$%&'*+.^`|~-]+$/, 'Enter a header name, such as Authorization')
    .max(200),
  value: z
    .string()
    .trim()
    .regex(/^[\t\x20-\x7e]*$/, 'Use only English letters, numbers and symbols')
    .max(4000),
})

/** Any service that takes one POST request with JSON for each email */
const CustomEmailSettingsSchema = z.object({
  provider: z.literal('custom'),
  url: z
    .string()
    .trim()
    .max(2000)
    .pipe(
      z.url({
        protocol: /^https?$/,
        error: 'Enter the full address, such as https://api.example.com/v1/send',
      }),
    ),
  /** Usually holds the API key, so every value counts as a secret */
  headers: z
    .array(CustomHeaderSchema)
    .max(20)
    .superRefine((headers, context) => {
      const names = headers.map(({ name }) => name.toLowerCase())
      for (const [index, name] of names.entries())
        if (names.indexOf(name) < index)
          context.addIssue({
            code: 'custom',
            path: [index, 'name'],
            message: 'This header is already in the list',
          })
    }),
  body: z
    .string()
    .trim()
    .max(20_000)
    .refine(isJson, { error: 'This is not valid JSON. Check the quotes and commas.', abort: true })
    .refine((body) => fieldsIn(body).every((name) => EMAIL_FIELDS.includes(name as EmailField)), {
      error: `Only these can be filled in: ${EMAIL_FIELDS.map((name) => `{{${name}}}`).join(', ')}`,
      abort: true,
    })
    .refine((body) => fieldsIn(body).includes('to'), {
      error: 'Put {{to}} where the address of the recipient goes',
    }),
  from,
})

/**
 * How alert emails are sent. A secret is the password, the API key or the value of a header.
 * The API returns every secret as empty text, and one that is sent back empty keeps the saved one.
 */
export const EmailSettingsSchema = z.discriminatedUnion('provider', [
  z.object({ provider: z.literal('resend'), apiKey, from }),
  z.object({ provider: z.literal('sendgrid'), apiKey, from }),
  z.object({
    provider: z.literal('mailgun'),
    apiKey,
    domain: z.string().trim().pipe(z.hostname('Enter the domain in Mailgun, such as mg.example.com')),
    /** Mailgun keeps the domains of each region apart, at different addresses */
    region: z.enum(['us', 'eu']),
    from,
  }),
  z.object({ provider: z.literal('postmark'), apiKey, from }),
  z.object({ provider: z.literal('brevo'), apiKey, from }),
  SmtpSettingsSchema,
  CustomEmailSettingsSchema,
])
export type EmailSettings = z.infer<typeof EmailSettingsSchema>
export type EmailProvider = EmailSettings['provider']
export type EmailSettingsOf<P extends EmailProvider> = Extract<EmailSettings, { provider: P }>

/** What sends alert emails, shared by the whole system */
export const EmailSetting = {
  scope: 'instance',
  /** From when SMTP was the only choice. Settings saved then have no provider. */
  key: 'smtp',
  schema: z.preprocess((saved) => ({ provider: 'smtp', ...(saved as object) }), EmailSettingsSchema),
} as const
