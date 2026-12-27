import type { DestinationInput, DestinationKind, Destinations, ManagedDestination } from '@vitthas/contracts'
import { EmailIcon, type Icon, MembersIcon, WebhookIcon } from '~/icons'

export const DESTINATION_ICONS: Record<DestinationKind, Icon> = {
  everyone: MembersIcon,
  webhook: WebhookIcon,
  email: EmailIcon,
}

type Added = {
  label: string
  /** The field for where the message goes */
  target: { label: string; type: string; placeholder: string; hint?: string }
}

/** The kinds that people add themselves */
export const ADDED_DESTINATIONS: Record<DestinationInput['kind'], Added> = {
  webhook: {
    label: 'Webhook',
    target: {
      label: 'Webhook URL',
      type: 'url',
      placeholder: 'https://example.com/hook',
      hint: 'Paste a Slack, Discord or Google Chat URL. Other services receive JSON.',
    },
  },
  email: {
    label: 'Email',
    target: {
      label: 'Email address',
      type: 'email',
      placeholder: 'ops@example.com',
      hint: 'For a shared inbox. People in your organization already get what goes to everyone.',
    },
  },
}

/** Who or what is behind a destination, for the line below its name. */
export function describeDestination({ kind, target }: ManagedDestination, people: Destinations['people']) {
  switch (kind) {
    case 'everyone': {
      const { total, reached } = people
      if (reached < total) return `Email to ${reached} of ${total} people`
      return total === 1 ? 'Email to you, and to everyone who joins later' : `Email to ${total} people`
    }
    case 'webhook':
      return new URL(target!).host
    case 'email':
      return 'Email'
  }
}
