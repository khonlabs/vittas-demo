import { z } from 'zod'
import { WorkSchema } from './common'
import { InsightSchema } from './deploy'

/** An address that doesn't answer, and its first failed check */
export const OutageSchema = z.object({ url: z.string(), since: z.number() })
export type Outage = z.infer<typeof OutageSchema>

/** The requests or the jobs of the last minutes, up to now */
const LatestWorkSchema = z.object({
  work: WorkSchema,
  minutes: z.number(),
  count: z.number(),
  failures: z.number(),
})
export type LatestWork = z.infer<typeof LatestWorkSchema>

/** Since when nothing came in */
const SilenceSchema = z.object({ work: WorkSchema, since: z.number() })

/**
 * Why Vittas itself can't say how the app is doing. With a full `disk` nothing new is stored, and when it `stopped`,
 * nothing looks at what is. It is `offline` when it can't get out to the addresses that it checks, and `behind` when only
 * a part of it doesn't look.
 */
const UncheckedSchema = z.object({
  why: z.enum(['disk', 'stopped', 'offline', 'behind']),
  /** When it last stored something or looked, null when it never did */
  since: z.number().nullable(),
})
export type Unchecked = z.infer<typeof UncheckedSchema>

/**
 * The one thing to know about a project right now, whatever period a page shows. The worst comes first,
 * and `fine` is only left when Vittas looked for everything else.
 */
export const SituationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('down'), addresses: z.array(OutageSchema).min(1) }),
  /** `most` means more than half of them, for certain */
  z.object({ kind: z.literal('failing'), share: z.enum(['most', 'some']), ...LatestWorkSchema.shape }),
  /** At this time there are usually `usual` of them within `minutes`, which is as long as the silence but never more than a day */
  z.object({
    kind: z.literal('silent'),
    ...SilenceSchema.shape,
    usual: z.number(),
    minutes: z.number(),
  }),
  /** Routes that a deploy made worse and that still are */
  z.object({ kind: z.literal('regressed'), insights: z.array(InsightSchema).min(1) }),
  /** `broken` are those that make requests fail. The others only make them slower. */
  z.object({ kind: z.literal('issues'), count: z.number(), broken: z.number() }),
  z.object({ kind: z.literal('alerts'), count: z.number() }),
  /** More failed than normal, but of so few that it can be chance */
  z.object({ kind: z.literal('unsure'), ...LatestWorkSchema.shape }),
  /** The fault is with Vittas, and says nothing about the app */
  z.object({ kind: z.literal('unchecked'), ...UncheckedSchema.shape }),
  /** Nothing came in, and nobody knows whether that is normal. Null when nothing ever did. */
  z.object({ kind: z.literal('quiet'), silence: SilenceSchema.nullable() }),
  /** `silence` is one that is normal at this time, such as at night */
  z.object({ kind: z.literal('fine'), silence: SilenceSchema.nullable() }),
])
export type Situation = z.infer<typeof SituationSchema>
