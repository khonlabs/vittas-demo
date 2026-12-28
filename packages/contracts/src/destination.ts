import { z } from 'zod'
import { EmailSchema } from './account'

/** Everyone in the organization gets an email. A webhook usually leads to a chat room, and an email to a shared inbox. */
export const DestinationKindSchema = z.enum(['everyone', 'webhook', 'email'])
export type DestinationKind = z.infer<typeof DestinationKindSchema>

/** A place that admins add for their organization. `everyone` is always there, so nobody adds it. */
export const DestinationInputSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('webhook'),
    name: z
      .string()
      .trim()
      .min(1, 'Name it, so your team knows where alerts go')
      .max(60, 'The name is longer than 60 characters'),
    target: z
      .string()
      .trim()
      .max(2000, 'The URL is longer than 2,000 characters')
      .pipe(z.url({ protocol: /^https?$/, error: 'Enter the full URL, such as https://example.com/hook' })),
  }),
  z.object({
    kind: z.literal('email'),
    /** Not used, because the address already says where it goes */
    name: z.string(),
    target: z.string().trim().toLowerCase().pipe(EmailSchema),
  }),
])
export type DestinationInput = z.infer<typeof DestinationInputSchema>

/** What everyone in the organization may see. Whoever has the URL of a webhook can post to it, so it isn't here. */
export const DestinationSchema = z.object({
  id: z.string(),
  kind: DestinationKindSchema,
  /** Ready to show, such as "#backend", "ops@example.com" or "Everyone in Shop team" */
  name: z.string(),
})
export type Destination = z.infer<typeof DestinationSchema>

/** What admins see */
export const ManagedDestinationSchema = DestinationSchema.extend({
  /** The URL or address. Null for everyone. */
  target: z.string().nullable(),
  /** The rules that send here. `project` is null for a rule that watches all projects. */
  rules: z.array(z.object({ id: z.string(), name: z.string(), project: z.string().nullable() })),
  /** Whether messages about the monthly limit go here */
  usageLimit: z.boolean(),
})
export type ManagedDestination = z.infer<typeof ManagedDestinationSchema>

export const DestinationsSchema = z.object({
  destinations: z.array(ManagedDestinationSchema),
  /** Webhooks always work, email needs the settings of the server first */
  canEmail: z.boolean(),
  /** How many people are in the organization, and how many of them get the emails to everyone */
  people: z.object({ total: z.number(), reached: z.number() }),
})
export type Destinations = z.infer<typeof DestinationsSchema>

/** What a rule or the monthly limit picks from the destinations of its organization */
export const DestinationIdsSchema = z.array(z.uuid())

export const DeliveryStatusSchema = z.enum(['pending', 'sent', 'failed'])

/** How a message went. Users need to know when the system sent one that never arrived. */
export const DeliverySchema = z.object({
  /** When it last arrived somewhere */
  sentAt: z.number().nullable(),
  /** Where it did not arrive */
  problems: z.array(
    z.object({
      /** The name of the destination, or who it is when some of everyone did not get it */
      to: z.string(),
      /** Why the latest attempt failed */
      error: z.string(),
      /** When the next attempt is due. Null when there are none left. */
      nextAttemptAt: z.number().nullable(),
    }),
  ),
})
export type Delivery = z.infer<typeof DeliverySchema>
