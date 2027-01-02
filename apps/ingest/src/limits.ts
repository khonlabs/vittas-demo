import { HTTPError } from 'elysia'

const MB = 1024 * 1024

/** Of one request, also after it was decompressed */
export const MAX_BODY_BYTES = 16 * MB

/** What one request may become in the database. Every row repeats names that the request has once, so without a limit 3 KB can become 130 MB. */
export const MAX_ROWS_BYTES = 64 * MB

/** OTLP exporters don't send it again, so this is only for what no app sends by itself */
export class TooLarge extends HTTPError.id('too-large', 413) {}

export const rowsTooLarge = () =>
  new TooLarge(`What one request becomes in the database can take ${MAX_ROWS_BYTES} bytes`)
