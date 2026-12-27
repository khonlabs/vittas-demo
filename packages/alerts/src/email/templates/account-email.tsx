import { Section, Text } from 'react-email'
import { Layout, OpenButton, Sentence, Title } from './layout'
import { FOREGROUND } from './theme'

export const CODE_TEXT = 'Enter this code to create your account. It works for 10 minutes.'
export const RESET_TEXT = 'Open this link to set a new password. It works once, within 24 hours.'
/** Anyone can enter someone else's address */
export const IGNORE_TEXT = "If this wasn't you, ignore this email. Nothing changes."

export const CodeEmail = ({ code }: { code: string }) => (
  <Layout preview={`${code} is your code for Vittas`} notes={[{ text: IGNORE_TEXT }]}>
    <Title badge="Your account" tone="good" title="Confirm your email">
      <Sentence>{CODE_TEXT}</Sentence>
    </Title>
    <Section className="pt-6">
      <Text className={`m-0 font-mono text-[32px] leading-10 font-semibold tracking-[6px] ${FOREGROUND}`}>
        {code}
      </Text>
    </Section>
  </Layout>
)

export const PasswordResetEmail = ({ url }: { url: string }) => (
  <Layout preview={RESET_TEXT} notes={[{ text: IGNORE_TEXT }]}>
    <Title badge="Your account" tone="good" title="Set a new password">
      <Sentence>{RESET_TEXT}</Sentence>
    </Title>
    <OpenButton url={url}>Set a new password</OpenButton>
  </Layout>
)
