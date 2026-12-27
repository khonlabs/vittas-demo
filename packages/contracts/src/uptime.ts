import { z } from 'zod'

/** How often an address can be checked, in minutes */
export const UPTIME_INTERVALS = [1, 5, 15] as const

/** An address that Vitthas calls on its own, to see whether it answers */
export const UptimeCheckInputSchema = z.object({
  url: z
    .string()
    .trim()
    .max(2000, 'The address is longer than 2,000 characters')
    .pipe(
      z.url({
        protocol: /^https?$/,
        // Two ways to write the same address must not become two checks
        normalize: true,
        error: 'Enter the full address, such as https://api.example.com/health',
      }),
    )
    .refine(
      (url) => !URL.canParse(url) || !(new URL(url).username || new URL(url).password),
      'Leave out the username and password, because everyone in the organization can see the address',
    ),
  intervalMinutes: z.literal(UPTIME_INTERVALS),
})
export type UptimeCheckInput = z.infer<typeof UptimeCheckInputSchema>

export const UptimeResultSchema = z.object({
  checkedAt: z.number(),
  up: z.boolean(),
  /** Null when no answer came */
  statusCode: z.number().nullable(),
  /** Until the answer started. Null when no answer came. */
  durationMs: z.number().nullable(),
  /** Why no answer came */
  error: z.string().nullable(),
})
export type UptimeResult = z.infer<typeof UptimeResultSchema>

/** A part of the last 24 hours */
const UptimeSlotSchema = z.object({
  ts: z.number(),
  /** 0 when the worker was stopped, or when the check is newer */
  checks: z.number(),
  failed: z.number(),
  /** The average of the answers. Null when no answer came. */
  durationMs: z.number().nullable(),
})
export type UptimeSlot = z.infer<typeof UptimeSlotSchema>

export const UptimeCheckSchema = z.object({
  id: z.string(),
  url: z.string(),
  intervalMinutes: z.number(),
  /** When the outage started that is still going on */
  downSince: z.number().nullable(),
  /** Null until the first check is done */
  latest: UptimeResultSchema.nullable(),
  /** The share of checks that were up, from 0 to 1, over as long as results are kept */
  uptime: z.number().nullable(),
  /** The last 24 hours, oldest first */
  slots: z.array(UptimeSlotSchema),
})
export type UptimeCheck = z.infer<typeof UptimeCheckSchema>
