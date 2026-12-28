import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'
import { api } from '~/lib/api'

export const useSignOut = (next = '/login') =>
  useMutation({
    mutationFn: api.signOut,
    meta: { refresh: false },
    // Full reload, so the old account's data doesn't stay in memory
    onSuccess: () => window.location.assign(next),
    onError: (error) => toast.error(error.message),
  })
