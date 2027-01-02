import type { AlertNotice } from '@vittas/contracts'
import { pageLink } from '@vittas/core'
import type { ReactNode } from 'react'
import { clock, type Message, type Note, scopeOf } from '../../message'
import { Layout, OpenButton, Sentence, Title } from './layout'
import type { Tone } from './theme'

export type AlertEmailProps<Notice extends AlertNotice> = {
  notice: Notice
  /** The same message as text, which has the page to open */
  message: Message
  publicUrl: string | undefined
  notes: Note[]
}

/** Makes a link to a page of the project. Null when the system does not know its own address, and in a test, whose pages don't exist. */
export type LinkTo = (path: string) => string | null

export const linksOf =
  (notice: AlertNotice, publicUrl: string | undefined): LinkTo =>
  (path) =>
    publicUrl && !notice.test ? pageLink(publicUrl, path, scopeOf(notice)) : null

type AlertFrameProps = AlertEmailProps<AlertNotice> & {
  /** The state in a word or two */
  badge: string
  tone: Tone
  title: string
  /** When it happened, which decides the name of the time zone in summer and winter */
  at: number
  /** Where and since when, below the title */
  summary: ReactNode
  /** What was going on, below the button */
  children: ReactNode
}

/** What every alert has in common: the title, the button, and which rule sent it */
export function AlertFrame({
  notice,
  message,
  publicUrl,
  notes,
  badge,
  tone,
  title,
  at,
  summary,
  children,
}: AlertFrameProps) {
  const { test, project, rule } = notice
  const origin = {
    text: `Sent by the alert rule "${rule.name}". Times are in ${clock.zone(at)}.`,
    link: 'See the alert rules',
    url: linksOf(notice, publicUrl)('/alerts'),
  }
  return (
    <Layout
      preview={message.lines.slice(1).join(' ')}
      place={project.name}
      tone={tone}
      notes={test ? notes : [origin, ...notes]}
    >
      <Title badge={badge} tone={tone} source={rule.name} title={title}>
        {summary}
        {test && <Sentence>This is a test. The numbers are examples.</Sentence>}
      </Title>
      <OpenButton url={message.url}>Open in Vittas</OpenButton>
      {children}
    </Layout>
  )
}
