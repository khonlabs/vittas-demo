import { z } from 'zod'
import { ErrorDetailSchema } from './error'
import { IssueDetailSchema } from './issue'
import { TraceLogsSchema } from './log'
import { TraceDetailSchema } from './trace'

/** What a page looked like when someone shared it. A copy, so the link shows nothing that happens later and outlives the traces. */
export const SharedContentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('error'), detail: ErrorDetailSchema }),
  z.object({ kind: z.literal('issue'), issue: IssueDetailSchema }),
  z.object({ kind: z.literal('trace'), detail: TraceDetailSchema, logs: TraceLogsSchema }),
])
export type SharedContent = z.infer<typeof SharedContentSchema>

export const ShareInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('error'), /** Its fingerprint */ id: z.string() }),
  z.object({ kind: z.literal('issue'), id: z.uuid() }),
  z.object({ kind: z.literal('trace'), id: z.string() }),
])
export type ShareInput = z.infer<typeof ShareInputSchema>

/** A link that opens one page for anyone who has it, without signing in */
export const ShareLinkSchema = z.object({
  id: z.string(),
  title: z.string(),
  /** The part of the link after `/share/` */
  token: z.string(),
  /** Null after that person left */
  createdBy: z.string().nullable(),
  createdAt: z.number(),
  expiresAt: z.number(),
})
export type ShareLink = z.infer<typeof ShareLinkSchema>

/** What a person with the link gets to see */
export const SharedPageSchema = z.object({
  title: z.string(),
  /** Name of the project it comes from */
  project: z.string(),
  createdAt: z.number(),
  expiresAt: z.number(),
  content: SharedContentSchema,
})
export type SharedPage = z.infer<typeof SharedPageSchema>
