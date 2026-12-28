import { useMutation } from '@tanstack/react-query'
import type { UsageLimit } from '@vittas/contracts'
import { toast } from 'sonner'
import { api } from '~/lib/api'

export function useUsageLimit(organization: string, onDone: () => void) {
  const done = (message: string) => {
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
