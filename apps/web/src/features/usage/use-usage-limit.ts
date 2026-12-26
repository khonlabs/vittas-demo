import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { UsageLimit } from '@vitthas/contracts'
import { toast } from 'sonner'
import { api } from '~/lib/api'

/** Changes to the limit also change the page, so both are loaded again before the form closes. */
export function useUsageLimit(organization: string, onDone: () => void) {
  const client = useQueryClient()
  const done = async (message: string) => {
    await client.invalidateQueries({ queryKey: ['usage', organization] })
    toast.success(message)
    onDone()
  }
  const onError = (error: Error) => toast.error(error.message)
  return {
    save: useMutation({
      mutationFn: (limit: UsageLimit) => api.saveUsageLimit(organization, limit),
      onSuccess: () => done('Monthly limit saved'),
      onError,
    }),
    remove: useMutation({
      mutationFn: () => api.removeUsageLimit(organization),
      onSuccess: () => done('Monthly limit removed'),
      onError,
    }),
  }
}
