import { useQuery } from '@tanstack/react-query'
import { JobNameSchema } from '@vittas/contracts'
import { queries } from '~/lib/queries'

/** What to check when a service has no data. While Vittas itself doesn't work, that says nothing about the service. */
export function NoDataHint() {
  const { data } = useQuery({ ...queries.status(), throwOnError: false })
  if (data?.isDiskFull)
    return 'The disk of Vittas is full and nothing new is stored, so this says nothing about the service.'
  if (data?.late.length === JobNameSchema.options.length)
    return 'Vittas itself has stopped, so this says nothing about the service.'
  return 'Try a longer time range, or check that the service is running.'
}
