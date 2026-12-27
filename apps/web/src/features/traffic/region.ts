import { ms, span } from '~/lib/format'
import type { Region } from './charts/request-cloud'

export const NO_REGION = { from: undefined, to: undefined, min: undefined, max: undefined }

/** The part of the chart that someone picked, if they did. */
export const regionOf = ({ from, to, min, max }: Partial<Region>): Region | undefined =>
  from === undefined || to === undefined ? undefined : { from, to, min, max }

export function describeRegion({ from, to, min, max }: Region) {
  const period = span(from, to)
  if (min !== undefined && max !== undefined) return `${period}, ${ms(min)} to ${ms(max)}`
  if (min !== undefined) return `${period}, slower than ${ms(min)}`
  if (max !== undefined) return `${period}, faster than ${ms(max)}`
  return period
}
