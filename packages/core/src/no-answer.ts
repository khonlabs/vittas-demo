import type { TraceSummary } from '@vittas/contracts'

/** The caller left before the app answered. Background jobs have no status either, but nobody waits for them. */
export const hasNoAnswer = ({ method, status, failed }: Pick<TraceSummary, 'method' | 'status' | 'failed'>) =>
  status === null && !failed && method !== 'JOB'
