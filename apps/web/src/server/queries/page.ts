import { rawAs } from '@vittas/clickhouse'
import type { Page, PageAddress } from '@vittas/contracts'

/** What a list is sorted by. All of it is SQL that comes from code. */
export type Order<Column extends string = string> = {
  column: Column
  /** The column as a number that survives JSON, and that number as a value of the column again */
  asNumber: string
  fromNumber: (value: number) => string
  /** Keeps rows with the same value in the same order. Hexadecimal. */
  tie: string
  direction: 'ASC' | 'DESC'
}

/** A row, by what its list is sorted by */
export type Placed = { value: number; tie: string }

/** A place between two rows. `seen` rows with this value and tie come before it. */
type Place = Placed & { side: 'after' | 'before'; seen: number }

type List<Row> = {
  order: Order
  address?: PageAddress
  pageSize: number
  /** How many rows of the list meet a condition */
  count: (condition?: string) => Promise<number>
  /** The rows that meet a condition, in this order and with `placeOf` */
  read: (slice: { condition?: string; limit: number; offset: number }) => Promise<Row[]>
}

/** What to select from ClickHouse besides the row */
export const placeOf = ({ asNumber, tie }: Order) =>
  [rawAs<number, 'value'>(asNumber, 'value'), rawAs<string, 'tie'>(tie, 'tie')] as const

const addressOf = (side: Place['side'], { value, tie }: Placed, seen: number): PageAddress =>
  `${side}_${value}_${tie}_${seen}`

const isSame = (a: Placed, b: Placed) => a.value === b.value && a.tie === b.tie

function placeFrom(address: PageAddress): Place {
  const [side, value, tie, seen] = address.split('_') as [Place['side'], string, string, string]
  return { side, value: Number(value), tie, seen: Number(seen) }
}

/**
 * One page of a list that gets new rows while someone reads it. The next page starts after the last row of this one, so it
 * neither repeats a row nor skips one, whatever arrived in between.
 */
export async function pageOfList<Row extends Placed>(list: List<Row>): Promise<Page<Row>> {
  const { address, count, order, pageSize, read } = list
  const place = address ? placeFrom(address) : undefined
  const [total, rank] = await Promise.all([count(), place ? rankOf(place, list) : 0])
  const isNext = place?.side === 'after'
  const start = isNext ? rank : Math.max(0, rank - pageSize)
  // One more than the page has says whether there is a next one, also when rows arrived since they were counted
  const limit = pageSize + 1
  const rows = isNext
    ? await read({ condition: fromPlace(place, order), limit, offset: place.seen })
    : await read({ limit, offset: start })
  // Everything on the last page can be gone while it is open. What comes before it is then the end of the list.
  if (rows.length === 0 && place)
    return pageOfList({ ...list, address: isNext ? addressOf('before', place, place.seen) : undefined })
  const items = rows.slice(0, pageSize)
  const [first, last] = [items[0], items.at(-1)]
  /** Rows can be equal in everything, such as the same line written twice at once. Then only their number tells where one is. */
  const seenBefore = (row: Row) => (isNext && isSame(row, place) ? place.seen : 0)
  const sameAs = (row: Row) => items.filter((item) => isSame(item, row)).length
  return {
    total,
    start,
    items,
    previous: first && start > 0 ? addressOf('before', first, seenBefore(first)) : null,
    next: last && rows.length > pageSize ? addressOf('after', last, seenBefore(last) + sameAs(last)) : null,
  }
}

/** How many rows come before a place. Few rows have its value, so only for those the tie is worked out. */
async function rankOf({ value, tie, seen }: Place, { order, count }: List<Placed>) {
  const at = order.fromNumber(value)
  const isBefore = order.direction === 'DESC' ? '>' : '<'
  const [higher, tied] = await Promise.all([
    count(`${order.column} ${isBefore} ${at}`),
    count(`${order.column} = ${at} AND ${order.tie} ${isBefore} '${tie}'`),
  ])
  return higher + tied + seen
}

/** The first part is for the index, which doesn't know the tie */
function fromPlace({ value, tie }: Place, order: Order) {
  const at = order.fromNumber(value)
  const isFrom = order.direction === 'DESC' ? '<=' : '>='
  return `${order.column} ${isFrom} ${at} AND (${order.column}, ${order.tie}) ${isFrom} (${at}, '${tie}')`
}
