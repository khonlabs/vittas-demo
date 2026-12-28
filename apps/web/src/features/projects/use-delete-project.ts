import { useMutation } from '@tanstack/react-query'
import type { Project } from '@vittas/contracts'
import { toast } from 'sonner'
import { api } from '~/lib/api'

export const useDeleteProject = ({ slug, organizationId }: Project) =>
  useMutation({
    mutationFn: () => api.deleteProject(slug),
    meta: { refresh: false },
    // Stay in the same organization, and reload fully so the deleted project's data doesn't stay in memory
    onSuccess: () => window.location.assign(`/?organization=${organizationId}`),
    onError: (error) => toast.error(error.message),
  })
