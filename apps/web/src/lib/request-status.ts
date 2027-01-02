import type { TraceSummary } from '@vittas/contracts'
import { hasNoAnswer } from '@vittas/core/no-answer'

export type RequestStatus = Pick<TraceSummary, 'method' | 'status' | 'failed'>

export function statusLabel(request: RequestStatus) {
  if (request.status !== null) return String(request.status)
  if (request.failed) return 'Failed'
  return hasNoAnswer(request) ? 'No answer' : 'OK'
}
