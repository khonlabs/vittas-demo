import type { ExportContents } from '@vitthas/contracts'
import { count, date } from '~/lib/format'

/** What an export has from the apps, as a sentence */
export function telemetryNote({ telemetry }: ExportContents) {
  if (!telemetry) return 'Without traces, logs and metrics.'
  const { records, from, to } = telemetry
  const size = `${count(records, 'record')} of traces, logs and metrics`
  if (from === null || to === null) return `${size}.`
  return date(from) === date(to)
    ? `${size}, from ${date(from)}.`
    : `${size}, from ${date(from)} to ${date(to)}.`
}
