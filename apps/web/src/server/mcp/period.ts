import { FixedRangeSchema, QuickRangeSchema } from '@vitthas/contracts'
import { z } from 'zod'

const HELP = `${QuickRangeSchema.options.join(', ')} until now, or two dates between a minute and a year apart, such as 2026-12-26T14:00Z/2026-12-26T15:30Z`

/** The time range of the API. Models write epoch times wrong, so a fixed range is two ISO dates here. */
export const PeriodSchema = z
  .union(
    [
      QuickRangeSchema,
      z
        .string()
        .transform((dates) => dates.split('/').map(Date.parse).join('-'))
        .pipe(FixedRangeSchema),
    ],
    { error: `Use ${HELP}` },
  )
  .describe(`The period to look at: ${HELP}`)
