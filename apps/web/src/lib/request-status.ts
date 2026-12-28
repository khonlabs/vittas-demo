import type { TraceSummary } from '@vittas/contracts'

export type RequestStatus = Pick<TraceSummary, 'method' | 'status' | 'failed'>

/** The caller left before the app answered. Background jobs have no status either, but nobody waits for them. */
export const hasNoAnswer = ({ method, status, failed }: RequestStatus) =>
  status === null && !failed && method !== 'JOB'

export function statusLabel(request: RequestStatus) {
  if (request.status !== null) return String(request.status)
  if (request.failed) return 'Failed'
  return hasNoAnswer(request) ? 'No answer' : 'OK'
}
