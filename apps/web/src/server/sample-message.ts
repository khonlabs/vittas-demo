import { DeliveryError } from '@vittas/alerts'
import type { IssuesNotice } from '@vittas/contracts'
import { ISSUE_KINDS } from '@vittas/core'
import type { Context } from './context'
import { NotDeliveredError } from './errors'

const MINUTE = 60_000

/** Looks like a real message, so people know beforehand what their team will see. An organization may not have a project yet. */
export function sampleNotice(project = { slug: 'shop', name: 'Shop' }): IssuesNotice {
  const minutesAgo = (minutes: number) => Date.now() - minutes * MINUTE
  const message = "Cannot read properties of undefined (reading 'price')"
  const frame = (fn: string, file: string, line: number) => ({ fn, file, line, inApp: true })
  return {
    event: 'newIssues',
    test: true,
    project,
    rule: {
      name: 'Sample alert',
      route: null,
      condition: { metric: 'newIssue', environment: null, routeId: null, kinds: ISSUE_KINDS },
    },
    total: 1,
    issues: [
      {
        id: 'sample',
        kind: 'error',
        fingerprint: 'sample',
        title: `TypeError: ${message}`,
        service: 'shop-api',
        environment: 'production',
        route: 'POST /checkout',
        impact: 'failed',
        evidence: [
          {
            id: 'E1',
            type: 'exception',
            traceId: 'sample',
            fingerprint: 'sample',
            exceptionType: 'TypeError',
            message,
            thrownIn: 'POST /checkout',
            count: null,
            stack: [
              frame('applyDiscount', 'src/checkout/pricing.ts', 48),
              frame('createOrder', 'src/checkout/orders.ts', 21),
            ],
          },
        ],
        times: 12,
        firstSeen: minutesAgo(4),
        reopenedAt: null,
        worsenedAt: null,
        suspectDeploy: {
          id: 'sample',
          service: 'shop-api',
          environment: 'production',
          version: '1.4.0',
          previousVersion: '1.3.2',
          ts: minutesAgo(12),
          message: 'Show related products',
          author: null,
        },
      },
    ],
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
