import type { AlertNotice, UsageNotice } from '@vittas/contracts'
import { render } from 'react-email'
import { composeMessage, type Note, toText } from '../message'
import { composeUsageMessage } from '../usage-message'
import type { Email } from './email'
import { AlertEmail } from './templates/alert-email'
import { TEST_TEXT, TestEmail } from './templates/test-email'
import { UsageEmail } from './templates/usage-email'

type Content = Pick<Email, 'subject' | 'text' | 'html'>

/** The same notice always gives the same email, because services refuse a retry that differs */
export async function composeEmail(
  notice: AlertNotice | UsageNotice,
  publicUrl: string | undefined,
  note?: Note,
): Promise<Content> {
  const notes = note ? [note] : []
  if (notice.event === 'usage') {
    const message = composeUsageMessage(notice, publicUrl)
    return {
      subject: `[${notice.organization.name}] ${message.title}`,
      text: toText(message, note),
      html: await render(<UsageEmail notice={notice} message={message} notes={notes} />),
    }
  }
  const message = composeMessage(notice, publicUrl)
  return {
    subject: `[${notice.project.name}] ${message.title}`,
    text: toText(message, note),
    html: await render(<AlertEmail notice={notice} message={message} publicUrl={publicUrl} notes={notes} />),
  }
}

/** Proves that the email settings work */
export const composeTestEmail = async (): Promise<Content> => ({
  subject: 'Test email from Vittas',
  text: TEST_TEXT,
  html: await render(<TestEmail />),
})
