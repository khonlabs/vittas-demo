import { useMutation } from '@tanstack/react-query'
import type { UptimeCheck, UptimeCheckInput } from '@vittas/contracts'
import { uptimeName } from '@vittas/core/uptime'
import { toast } from 'sonner'
import { api } from '~/lib/api'
import { useScope } from '~/lib/scope'

export function useAddCheck() {
  const { project } = useScope()
  return useMutation({ mutationFn: (input: UptimeCheckInput) => api.addUptimeCheck(project, input) })
}

export function useDeleteCheck() {
  const { project } = useScope()
  return useMutation({
    mutationFn: (check: UptimeCheck) => api.deleteUptimeCheck(project, check.id),
    onSuccess: (_, { url }) => toast.success(`${uptimeName(url)} is no longer checked`),
    onError: (error) => toast.error(error.message),
  })
}
