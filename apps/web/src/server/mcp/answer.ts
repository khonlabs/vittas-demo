/** Fields of the API that hold a point in time, such as `ts`, `firstSeen`, `createdAt` and `downSince` */
const TIME = /^ts$|(?:At|Seen|Since)$/

/** Claude Code puts an answer of more than 50,000 characters into a file, and other assistants cut it off anywhere */
export const MAX_ANSWER = 40_000
/** Long enough for a stack line or a query. Apps can put anything in an attribute. */
const MAX_TEXT = 2_000
/** Of an answer that is too long. Half a message still helps, and a row that is missing doesn't. */
const SHORTER = [500, 100]

const HOW_TO_GET_THE_REST =
  'The answer was too long. Ask about a shorter time, one service or one environment, or for the same page with a lower `limit`, where the tool has one. Its `next` then goes on after the last row that you read.'

/**
 * Turns what the API returns into text for a model. Models misread epoch times, so those become ISO dates.
 * Empty fields, long decimals and very long texts only cost the assistant tokens.
 */
const written = (answer: unknown, maxText = MAX_TEXT): string =>
  JSON.stringify(answer, (key, field: unknown) => {
    if (field === null) return undefined
    if (typeof field === 'number') {
      if (TIME.test(key)) return new Date(field).toISOString()
      return Number.isInteger(field) ? field : Number(field.toPrecision(4))
    }
    if (typeof field === 'string' && field.length > maxText)
      return `${field.slice(0, maxText).toWellFormed()}… (${field.length - maxText} more characters)`
    return field
  })

type List = { name: string; items: unknown[]; length: number }

/** Every list that can lose its end, also inside of other lists */
const listsIn = (value: unknown, name = ''): List[] => {
  if (typeof value !== 'object' || value === null) return []
  const inside = Object.entries(value).flatMap(([key, field]) =>
    listsIn(field, name ? `${name}.${key}` : key),
  )
  if (!Array.isArray(value) || value.length < 2) return inside
  return [{ name, items: value, length: JSON.stringify(value).length }, ...inside]
}

/** Takes rows from the end of the longest list until the answer is short enough, and says how many are missing where */
function withoutEnds(answer: object): string {
  const leftOut: Record<string, number> = {}
  for (;;) {
    const isCut = Object.keys(leftOut).length > 0
    // The next page starts after the rows that are missing here, so nobody would see that they skipped them
    const text = JSON.stringify(
      isCut ? { ...answer, next: undefined, leftOut, hint: HOW_TO_GET_THE_REST } : answer,
    )
    const [longest] = listsIn(answer).toSorted((a, b) => b.length - a.length)
    if (text.length <= MAX_ANSWER || !longest) return text
    const { name, items } = longest
    let tooLong = text.length - MAX_ANSWER
    while (tooLong > 0 && items.length > 1) {
      tooLong -= JSON.stringify(items.pop()).length
      leftOut[name] = (leftOut[name] ?? 0) + 1
    }
  }
}

/** What an assistant reads, never longer than `MAX_ANSWER` */
export function toText(answer: object): string {
  let text = written(answer)
  for (const maxText of SHORTER)
    if (text.length > MAX_ANSWER) text = withoutEnds(JSON.parse(written(answer, maxText)))
  return text
}

/**
 * The items that say the most and fit together in this many characters, in their own order.
 * The most interesting one is always there.
 */
export function mostInteresting<Item>(
  items: Item[],
  maxLength: number,
  byInterest: (a: Item, b: Item) => number,
): Item[] {
  const kept = new Set<Item>()
  let length = 0
  for (const item of items.toSorted(byInterest)) {
    length += written(item).length
    if (length > maxLength && kept.size > 0) break
    kept.add(item)
  }
  return items.filter((item) => kept.has(item))
}
