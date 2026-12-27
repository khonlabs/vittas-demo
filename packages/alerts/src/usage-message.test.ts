import { expect, test } from 'bun:test'
import type { UsageNotice } from '@vitthas/contracts'
import { toText } from './message'
import { composeUsageMessage } from './usage-message'

const NOTICE: UsageNotice = {
  event: 'usage',
  test: false,
  organization: { id: '01a2ae4a-0000-7000-8000-000000000001', name: 'Backend' },
  month: '2026-12',
  percent: 80,
  usedBytes: 8_100_000_000,
  limitBytes: 10_000_000_000,
  estimatedBytes: 12_400_000_000,
}

test('the message says how much is used, where it is going, and that nothing is lost', () => {
  expect(toText(composeUsageMessage(NOTICE, 'https://vitthas.example.com'))).toBe(
    [
      '80% of the monthly limit is used',
      'Backend, December 2026',
      '8.1 GB of 10 GB stored.',
      'At this rate the month ends with about 12.4 GB.',
      'Vitthas keeps receiving data, also above the limit.',
      'https://vitthas.example.com/organization/usage?organization=01a2ae4a-0000-7000-8000-000000000001&month=2026-12',
    ].join('\n'),
  )
})

test('without an estimate or a public address the message leaves them out', () => {
  const message = composeUsageMessage({ ...NOTICE, estimatedBytes: null }, undefined)
  expect(message.url).toBeNull()
  expect(message.lines).toHaveLength(3)
})
