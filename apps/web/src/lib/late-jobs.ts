import type { JobName, Status } from '@vittas/contracts'

/** Whether one of these jobs is late, or a full disk keeps what is new from it. A page then can't say that all is well. */
export function findNothingNew({ late, isDiskFull }: Status, jobs: JobName[]) {
  // Vittas calls the addresses itself, so a full disk hides nothing about them
  const isBlind = isDiskFull && jobs.some((job) => job !== 'check-uptime')
  return isBlind || late.some(({ job }) => jobs.includes(job))
}
