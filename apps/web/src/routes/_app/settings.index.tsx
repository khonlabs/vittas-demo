import { createFileRoute, redirect } from '@tanstack/react-router'
import { loadCanEdit } from '~/lib/scope'

export const Route = createFileRoute('/_app/settings/')({
  beforeLoad: async ({ context: { queryClient }, search }) => {
    const canEdit = await loadCanEdit(queryClient, search)
    // Usage is the only one that members can open
    throw redirect({ to: canEdit ? '/settings/connect' : '/settings/usage', search, replace: true })
  },
})
