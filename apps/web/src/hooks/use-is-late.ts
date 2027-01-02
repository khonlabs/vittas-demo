import { useQuery } from '@tanstack/react-query'
import type { JobName } from '@vittas/contracts'
import { findNothingNew } from '~/lib/late-jobs'
import { queries } from '~/lib/queries'

/** Whether what these jobs of Vittas itself find is from before. A page then can't say that all is well. */
export function useIsLate(...jobs: JobName[]) {
  const { data } = useQuery({ ...queries.status(), throwOnError: false })
  return data !== undefined && findNothingNew(data, jobs)
}
