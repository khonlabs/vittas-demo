import type { ServiceNumbers, Work } from '@vittas/contracts'

type WorkWords = {
  label: string
  /** One of them, for `count`. */
  noun: string
}

export const WORK: Record<Work, WorkWords> = {
  requests: { label: 'Requests', noun: 'request' },
  jobs: { label: 'Jobs', noun: 'job' },
}

/** What a background job has where a request has GET or POST. */
export const JOB = 'JOB'

/** The two sets of numbers of a service, or the one that it has. What it did most in the period comes first. */
export const workOf = ({ requests, jobs }: ServiceNumbers) =>
  [requests && { work: 'requests' as const, ...requests }, jobs && { work: 'jobs' as const, ...jobs }]
    .filter((set) => set !== null)
    .toSorted((a, b) => b.count - a.count)
