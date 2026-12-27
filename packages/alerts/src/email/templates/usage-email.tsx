import type { UsageNotice } from '@vittas/contracts'
import { bytes, monthName } from '@vittas/core'
import type { AlertMessage, Note } from '../../message'
import { LimitBar } from './charts'
import { Layout, OpenButton, Sentence, Stats, Title } from './layout'

type UsageEmailProps = { notice: UsageNotice; message: AlertMessage; notes: Note[] }

export function UsageEmail({ notice, message, notes }: UsageEmailProps) {
  const { test, organization, month, percent, usedBytes, limitBytes, estimatedBytes } = notice
  return (
    <Layout preview={message.lines.slice(1).join(' ')} place={organization.name} tone="warn" notes={notes}>
      <Title
        badge="Monthly limit"
        tone="warn"
        source={monthName(month)}
        title={`${percent}% of the monthly limit is used`}
      >
        <Sentence>Vittas keeps receiving data, also above the limit.</Sentence>
        {test && <Sentence>This is a test. The numbers are examples.</Sentence>}
      </Title>
      <OpenButton url={message.url}>Open in Vittas</OpenButton>
      <Stats
        stats={[
          { label: 'Stored', value: bytes(usedBytes) },
          { label: 'Limit', value: bytes(limitBytes) },
          ...(estimatedBytes === null
            ? []
            : [{ label: 'Month end', value: bytes(estimatedBytes), note: 'at this rate' }]),
        ]}
      />
      <LimitBar used={usedBytes / limitBytes} estimated={(estimatedBytes ?? 0) / limitBytes} />
    </Layout>
  )
}
