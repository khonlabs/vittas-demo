import type { UsageNotice } from '@vittas/contracts'
import { bytes, monthName, pageLink } from '@vittas/core'
import type { AlertMessage } from './message'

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
      'Vittas keeps receiving data, also above the limit.',
    ],
    url: publicUrl
      ? pageLink(publicUrl, '/organization/usage', { organization: organization.id, month })
      : null,
  }
}
