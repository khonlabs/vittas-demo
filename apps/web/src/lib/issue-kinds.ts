import type { Issue, IssueKind } from '@vittas/contracts'
import { failsRequests } from '@vittas/core/impact'
import { ISSUE_KIND_LABELS } from '@vittas/core/issue-kind'
import {
  ErrorIcon,
  type Icon,
  MoreFailuresIcon,
  RepeatedQueryIcon,
  SlowDependencyIcon,
  SlowerIcon,
} from '~/icons'

type Kind = {
  label: string
  Icon: Icon
  /** What to try next. The errors page has its own details, so it needs no advice here. */
  advice?: string
}

/** The name and advice for each kind of issue, the same on every page. */
export const KINDS: Record<IssueKind, Kind> = {
  error: { label: ISSUE_KIND_LABELS.error, Icon: ErrorIcon },
  error_rate_regression: {
    label: ISSUE_KIND_LABELS.error_rate_regression,
    Icon: MoreFailuresIcon,
    advice:
      'Start with the most frequent error in the evidence. If it started with a deploy, compare its stack trace with the files that deploy changed.',
  },
  latency_regression: {
    label: ISSUE_KIND_LABELS.latency_regression,
    Icon: SlowerIcon,
    advice:
      'Start at the step that grew. If it started with a deploy, compare that step with the files that deploy changed.',
  },
  repeated_query: {
    label: ISSUE_KIND_LABELS.repeated_query,
    Icon: RepeatedQueryIcon,
    advice: 'Fetch all rows with one query, not one row at a time in a loop.',
  },
  slow_dependency: {
    label: ISSUE_KIND_LABELS.slow_dependency,
    Icon: SlowDependencyIcon,
    advice:
      "Set a shorter timeout, cache the response, or move the call to a background job if users don't need the result.",
  },
}

type Known = Pick<Issue, 'kind' | 'status' | 'impact'>

/** What an issue is called. An error that did no harm says so, because people look at the others first. */
export function labelOf({ kind, impact }: Omit<Known, 'status'>) {
  if (impact === 'handled') return 'Handled error'
  if (impact === 'background') return 'Background error'
  return KINDS[kind].label
}

/** Of the icon of an issue: red when requests fail, yellow when they still work, and gray when nobody has to look. */
export function issueColor({ status, ...issue }: Known) {
  if (status !== 'open' || issue.impact === 'background') return 'text-muted-foreground'
  return failsRequests(issue) ? 'text-critical-ink' : 'text-warn-ink'
}

/** Of the bars that count an error, in the color of its icon. They stay when somebody resolves it. */
export function barColor(issue: Omit<Known, 'status'>) {
  if (issue.impact === 'background') return 'var(--muted-foreground)'
  return failsRequests(issue) ? 'var(--critical)' : 'var(--warn)'
}
