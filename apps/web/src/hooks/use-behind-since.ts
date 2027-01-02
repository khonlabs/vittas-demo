import { useQueryClient } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { behindSince } from '~/lib/query-client'

/** When the oldest data on the page is from, while reading it again fails. Null while everything is up to date. */
export function useBehindSince() {
  const client = useQueryClient()
  return useSyncExternalStore(
    (onChange) => client.getQueryCache().subscribe(onChange),
    () => behindSince(client),
    () => null,
  )
}
