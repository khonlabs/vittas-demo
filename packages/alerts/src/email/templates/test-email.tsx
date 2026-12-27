import { Layout, Sentence, Title } from './layout'

export const TEST_TEXT = 'If you received this message, Vittas can now send alerts by email.'

/** Sent from the email settings, before there is an alert to show */
export const TestEmail = () => (
  <Layout preview={TEST_TEXT}>
    <Title badge="Test" tone="good" title="Email works">
      <Sentence>{TEST_TEXT}</Sentence>
    </Title>
  </Layout>
)
