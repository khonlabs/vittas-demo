import { createFileRoute, redirect } from '@tanstack/react-router'
import { loadCanEdit } from '~/lib/scope'

export const Route = createFileRoute('/_app/settings/')({
  beforeLoad: async ({ context: { queryClient }, search }) => {
    const canEdit = await loadCanEdit(queryClient, search)
    throw redirect({
      to: search.project && canEdit ? '/settings/project' : '/settings/organization',
      search,
      replace: true,
    })
  },
})
