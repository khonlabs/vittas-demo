import { composeIssuesMessage } from './issues-message'
import { composeLevelMessage } from './level-message'
import type { Message, Notice } from './message'
import { composeUsageMessage } from './usage-message'

/** Without a public address, the message has no link */
export function composeMessage(notice: Notice, publicUrl: string | undefined): Message {
  switch (notice.event) {
    case 'usage':
      return composeUsageMessage(notice, publicUrl)
    case 'newIssues':
      return composeIssuesMessage(notice, publicUrl)
    case 'firing':
    case 'recovered':
      return composeLevelMessage(notice, publicUrl)
  }
}
