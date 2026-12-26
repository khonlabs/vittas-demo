import type { Dimension } from '@vitthas/contracts'
import { frameworkLabel } from '@vitthas/semantics'

/** What the requests can be split and filtered by, in the order in which it is offered. */
export const DIMENSIONS: Record<Dimension, string> = {
  route: 'Route',
  service: 'Service',
  version: 'Version',
  code: 'Status',
  method: 'Method',
  environment: 'Environment',
  framework: 'Framework',
}

/** Background jobs have no status, and not every app sends its version or environment. */
export function dimensionValue(dimension: Exclude<Dimension, 'route'>, value: string | number) {
  if (dimension === 'code') return Number(value) ? String(value) : 'No status'
  if (dimension === 'framework') return frameworkLabel(String(value)) || 'Not set'
  return String(value) || 'Not set'
}
