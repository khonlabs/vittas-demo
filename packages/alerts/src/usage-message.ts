import type { UsageNotice } from '@vitthas/contracts'
import { bytes, monthName } from '@vitthas/core'
import type { AlertMessage } from './message'

function urlOf({ organization, month }: UsageNotice, publicUrl: string) {
  const url = new URL('/usage', publicUrl)
  url.searchParams.set('organization', organization.id)
  url.searchParams.set('month', month)
  return url.href
}

/** The same text on every channel, like the one of an alert */
export const composeUsageMessage = (notice: UsageNotice, publicUrl: string | undefined): AlertMessage => {
  const { test, organization, month, percent, usedBytes, limitBytes, estimatedBytes } = notice
  return {
    title: `${test ? 'Test: ' : ''}${percent}% of the monthly limit is used`,
    lines: [
      `${organization.name}, ${monthName(month)}`,
      `${bytes(usedBytes)} of ${bytes(limitBytes)} stored.`,
      ...(estimatedBytes === null
        ? []
        : [`At this rate the month ends with about ${bytes(estimatedBytes)}.`]),
      'Vitthas keeps receiving data, also above the limit.',
    ],
    url: publicUrl ? urlOf(notice, publicUrl) : null,
  }
}
