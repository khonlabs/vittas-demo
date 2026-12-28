import { DeliveryError } from '@vittas/alerts'
import type { AlertNotice } from '@vittas/contracts'
import type { Context } from './context'
import { NotDeliveredError } from './errors'

const MINUTE = 60_000
const LIMIT = 300
/** The response time of the last hour, in ms */
const VALUES = [
  82, 90, 85, 88, 95, 91, 87, 92, 99, 94, 90, 86, 93, 97, 90, 101, 95, 92, 88, 96, 104, 98, 110, 121, 160,
  214, 286, 377, 451, 512,
]

/** Looks like a real message, so people know beforehand what their team will see. An organization may not have a project yet. */
export function sampleNotice(project = { slug: 'shop', name: 'Shop' }): AlertNotice {
  const now = Date.now()
  const minutesAgo = (minutes: number) => now - minutes * MINUTE
  return {
    event: 'firing',
    test: true,
    project,
    rule: {
      name: 'Sample alert',
      metric: 'p95',
      environment: null,
      routeId: null,
      route: null,
      threshold: LIMIT,
      windowMinutes: 15,
    },
    incident: { start: minutesAgo(4), end: null, peak: Math.max(...VALUES) },
    deploys: [
      {
        id: 'sample',
        service: 'shop-api',
        environment: 'production',
        version: '1.4.0',
        previousVersion: '1.3.2',
        ts: minutesAgo(12),
        message: 'Show related products',
        author: null,
      },
    ],
    errors: [],
    traffic: {
      series: VALUES.map((value, index) => ({ ts: minutesAgo(2 * (VALUES.length - 1 - index)), value })),
      requests: 1240,
      affected: 132,
      routes: [
        {
          id: 'products',
          name: 'GET /products',
          service: 'shop-api',
          requests: 420,
          affected: 118,
          value: 812,
        },
        {
          id: 'product',
          name: 'GET /products/:id',
          service: 'shop-api',
          requests: 310,
          affected: 14,
          value: 341,
        },
      ],
    },
  }
}

/** Waits for the test to be delivered. If it fails, people see the same reason the worker would run into. */
export async function confirmDelivery({ log }: Pick<Context, 'log'>, sending: Promise<void>) {
  try {
    await sending
  } catch (error) {
    if (!(error instanceof DeliveryError)) throw error
    log.warn('Could not send the test message', { error })
    throw new NotDeliveredError(error.message)
  }
}
