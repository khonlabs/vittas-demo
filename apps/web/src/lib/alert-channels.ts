import type { AlertChannel } from '@vitthas/contracts'
import { EmailIcon, type Icon, WebhookIcon } from '~/icons'

type Channel = {
  label: string
  Icon: Icon
  /** The field for where the message goes */
  target: { label: string; type: string; placeholder: string; hint?: string }
}

export const ALERT_CHANNELS: Record<AlertChannel, Channel> = {
  webhook: {
    label: 'Webhook',
    Icon: WebhookIcon,
    target: {
      label: 'Webhook URL',
      type: 'url',
      placeholder: 'https://example.com/hook',
      hint: 'Paste a Slack, Discord or Google Chat URL. Other services receive JSON.',
    },
  },
  email: {
    label: 'Email',
    Icon: EmailIcon,
    target: { label: 'Send to', type: 'email', placeholder: 'dev@example.com' },
  },
}
