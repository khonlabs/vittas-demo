import { z } from 'zod'

/**
 * Where a page of a list begins or ends: after or before a row, which is named by what the list is sorted by. A number of
 * rows to skip would mean other rows as soon as new ones arrive, and then a page repeats what was on the one before.
 */
export const PageAddressSchema = z
  .string()
  .regex(/^(after|before)_\d{1,16}(\.\d{1,20})?(e-\d{1,3})?_[0-9A-Fa-f]{1,32}_\d{1,9}$/)
export type PageAddress = z.infer<typeof PageAddressSchema>

/** A part of a list that is too long for one answer */
export const pageSchema = <Item extends z.ZodType>(item: Item) =>
  z.object({
    /** All that match the filters now */
    total: z.number(),
    /** How many of them come before this page */
    start: z.number(),
    items: z.array(item),
    /** Null for the first page */
    previous: PageAddressSchema.nullable(),
    /** Null for the last page */
    next: PageAddressSchema.nullable(),
  })
/** One part of a list, before its items are what the API answers */
export type Page<Item> = {
  total: number
  start: number
  items: Item[]
  previous: PageAddress | null
  next: PageAddress | null
}
