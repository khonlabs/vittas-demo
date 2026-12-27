import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { UptimeCheck, UptimeCheckInput } from '@vitthas/contracts'
import { uptimeName } from '@vitthas/core/uptime'
import { toast } from 'sonner'
import { api } from '~/lib/api'
import { queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'

export function useAddCheck() {
  const { project } = useScope()
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: UptimeCheckInput) => api.addUptimeCheck(project, input),
    onSuccess: () => client.invalidateQueries(queries.uptime(project)),
  })
}

export function useDeleteCheck() {
  const { project } = useScope()
  const client = useQueryClient()
  return useMutation({
    mutationFn: (check: UptimeCheck) => api.deleteUptimeCheck(project, check.id),
    onSuccess: async (_, { url }) => {
      await client.invalidateQueries(queries.uptime(project))
      toast.success(`${uptimeName(url)} is no longer checked`)
    },
    onError: (error) => toast.error(error.message),
  })
}
