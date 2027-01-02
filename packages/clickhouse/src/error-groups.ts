import type { ErrorImpact } from '@vittas/contracts'
import type { ClickHouseQuery } from './client'
import { longList, rawAs } from './expressions'

type FirstOccurrence = { environment: string; service_version: string }
type LatestOccurrence = {
  trace_id: string
  environment: string
  service_version: string
  service: string
  route_id: string
  method: string
  route: string
  layer: string
  native: string
  span_name: string
  type: string
  message: string
}

/** Groups of errors with details of the first and latest occurrence. The caller adds filters and calls `execute`. */
export const selectErrorGroups = (query: ClickHouseQuery) =>
  query
    .table('error_groups')
    .select([
      'project_id',
      'fingerprint',
      // ClickHouse may not have merged rows of the same group yet, so merge them while reading
      rawAs<number, 'first_seen'>('toUnixTimestamp64Milli(min(first).time)', 'first_seen'),
      rawAs<number, 'last_seen'>('toUnixTimestamp64Milli(max(latest).time)', 'last_seen'),
      rawAs<FirstOccurrence, 'first_occurrence'>('min(first)', 'first_occurrence'),
      rawAs<LatestOccurrence, 'latest_occurrence'>('max(latest)', 'latest_occurrence'),
      rawAs<ErrorImpact, 'worst_impact'>('max(impact)', 'worst_impact'),
    ])
    .groupBy(['project_id', 'fingerprint'])

/** What one list has room for. An error with more has another message each time, and its latest ones are what people look at. */
const MAX_FINGERPRINTS = 5_000

/** For `where`: what belongs to one error. It has a fingerprint for each of its messages, and the latest have to come first. */
export const isOneOf = (fingerprints: string[]) =>
  longList('fingerprint', 'in', fingerprints.slice(0, MAX_FINGERPRINTS))
