import { type IssueKind, IssueKindSchema } from '@vittas/contracts'
import { failsRequests } from './impact'

/** What people call each kind, on every page and in every message */
export const ISSUE_KIND_LABELS: Record<IssueKind, string> = {
  error: 'Error',
  error_rate_regression: 'More failures',
  latency_regression: 'Slower',
  repeated_query: 'Repeated query',
  slow_dependency: 'Waiting on another service',
}

const canFail = (kind: IssueKind) => failsRequests({ kind, impact: null })

/** Every kind, in the order to look at them: those that make requests fail come first */
export const ISSUE_KINDS = IssueKindSchema.options.toSorted((a, b) => Number(canFail(b)) - Number(canFail(a)))
