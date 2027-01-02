import { render } from 'react-email'
import { composeMessage } from '../compose-message'
import { type Message, type Note, type Notice, toText } from '../message'
import type { Email } from './email'
import { CODE_TEXT, CodeEmail, IGNORE_TEXT, PasswordResetEmail, RESET_TEXT } from './templates/account-email'
import { IssuesEmail } from './templates/issues-email'
import { LevelEmail } from './templates/level-email'
import { TEST_TEXT, TestEmail } from './templates/test-email'
import { UsageEmail } from './templates/usage-email'

type Content = Pick<Email, 'subject' | 'text' | 'html'>

type EmailProps = { notice: Notice; message: Message; publicUrl: string | undefined; notes: Note[] }

function NoticeEmail({ notice, ...props }: EmailProps) {
  switch (notice.event) {
    case 'usage':
      return <UsageEmail notice={notice} {...props} />
    case 'newIssues':
      return <IssuesEmail notice={notice} {...props} />
    case 'firing':
    case 'recovered':
      return <LevelEmail notice={notice} {...props} />
  }
}

/** The same notice always gives the same email, because services refuse a retry that differs */
export async function composeEmail(
  notice: Notice,
  publicUrl: string | undefined,
  note?: Note,
): Promise<Content> {
  const message = composeMessage(notice, publicUrl)
  const { name } = notice.event === 'usage' ? notice.organization : notice.project
  return {
    subject: `[${name}] ${message.title}`,
    text: toText(message, note),
    html: await render(
      <NoticeEmail notice={notice} message={message} publicUrl={publicUrl} notes={note ? [note] : []} />,
    ),
  }
}

/** Proves that the email settings work */
export const composeTestEmail = async (): Promise<Content> => ({
  subject: 'Test email from Vittas',
  text: TEST_TEXT,
  html: await render(<TestEmail />),
})

/** Proves that someone who signs up can read their email address */
export const composeCodeEmail = async (code: string): Promise<Content> => ({
  subject: `${code} is your code for Vittas`,
  text: [CODE_TEXT, code, IGNORE_TEXT].join('\n\n'),
  html: await render(<CodeEmail code={code} />),
})

export const composePasswordResetEmail = async (url: string): Promise<Content> => ({
  subject: 'Set a new password for Vittas',
  text: [RESET_TEXT, url, IGNORE_TEXT].join('\n\n'),
  html: await render(<PasswordResetEmail url={url} />),
})
