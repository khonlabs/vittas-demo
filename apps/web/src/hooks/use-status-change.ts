import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { IssueStatus } from '@vittas/contracts'
import { toast } from 'sonner'
import { isStillSaving } from '~/lib/api-error'
import { STATUS_LABEL } from '~/lib/issue-status'
import { useScope } from '~/lib/scope'

/** Long enough to read and still undo. */
const UNDO_MS = 10_000

type Options<T> = {
  /** The query that shows these items. */
  kind: 'issues' | 'errors'
  send: (project: string, item: T, status: IssueStatus) => Promise<unknown>
  /** The cached data after this item changes status. */
  patch: (data: unknown, item: T, status: IssueStatus) => unknown
  nameOf: (item: T) => string
}

/** Changes the status on screen right away, with an undo in the toast. */
export function useStatusChange<T extends { status: IssueStatus }>({
  kind,
  send,
  patch,
  nameOf,
}: Options<T>) {
  const { project } = useScope()
  const client = useQueryClient()
  const queryKey = [kind, project]
  const { mutate } = useMutation({
    mutationFn: async ({ item, status }: { item: T; status: IssueStatus }) => {
      await send(project, item, status)
      // Not in `onSuccess`, which waits until the page has read everything again. The change shows already, and so does the way back.
      toast.success(`${nameOf(item)}: ${STATUS_LABEL[status]}`, {
        duration: UNDO_MS,
        action: { label: 'Undo', onClick: () => setStatus({ ...item, status }, item.status) },
      })
    },
    // The page already shows the change, so users don't need to know that a brand new error waits for the next worker run
    retry: (failures, error) => isStillSaving(error) && failures < 8,
    retryDelay: 2000,
    onMutate: async ({ item, status }) => {
      await client.cancelQueries({ queryKey })
      const previous = client.getQueriesData({ queryKey })
      client.setQueriesData({ queryKey }, (data: unknown) => data && patch(data, item, status))
      return { previous }
    },
    onError: (error, _change, context) => {
      for (const [key, data] of context?.previous ?? []) client.setQueryData(key, data)
      toast.error(error.message)
    },
  })

  function setStatus(item: T, status: IssueStatus): void {
    mutate({ item, status })
  }
  return setStatus
}
