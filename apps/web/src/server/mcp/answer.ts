/** Fields of the API that hold a point in time */
const TIMES = new Set(['ts', 'firstSeen', 'lastSeen', 'reopenedAt', 'recoveredAt', 'createdAt', 'lastSeenAt'])

/** Long enough for a stack line or a query. Apps can put anything in an attribute. */
const MAX_TEXT = 2_000

/**
 * Turns what the API returns into text for a model. Models misread epoch times, so those become ISO dates.
 * Empty fields, long decimals and very long texts only cost the assistant tokens.
 */
export const toText = (value: unknown) =>
  JSON.stringify(value, (key, field: unknown) => {
    if (field === null) return undefined
    if (typeof field === 'number') {
      if (TIMES.has(key)) return new Date(field).toISOString()
      return Number.isInteger(field) ? field : Number(field.toPrecision(4))
    }
    if (typeof field === 'string' && field.length > MAX_TEXT)
      return `${field.slice(0, MAX_TEXT).toWellFormed()}… (${field.length - MAX_TEXT} more characters)`
    return field
  })
