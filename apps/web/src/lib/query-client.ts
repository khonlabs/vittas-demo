import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query'
import { isSignedOut, isTemporary } from './api-error'

declare module '@tanstack/react-query' {
  interface Register {
    mutationMeta: {
      /** False when no page shows what it changes, or when the whole page loads again after it */
      refresh?: false
    }
  }
}

/** For pages that don't read on their own. Without it, they would say that they are behind until someone reloads. */
const RECOVERY_MS = 30_000

/** How every page reads data, tries again, and hears about changes */
export function createQueryClient() {
  /** What someone typed is still on the page, and the error tells them how to save it */
  const wasRefusedWithoutSession = () =>
    client
      .getMutationCache()
      .getAll()
      .some(({ state }) => isSignedOut(state.error))

  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({
      onError: (error) => {
        // Loading the page again leads to signing in, and leaves nothing of the old session in memory
        if (isSignedOut(error) && !wasRefusedWithoutSession()) globalThis.window?.location.reload()
      },
    }),
    // A change on one page often shows on others too, so after it nothing counts as fresh
    mutationCache: new MutationCache({
      // Waits for the page that is open, so it is up to date when it says that something was saved
      onSuccess: (_data, _input, _context, { meta }) =>
        meta?.refresh === false ? undefined : client.invalidateQueries(),
      onError: (error, _input, _context, { meta }) => {
        // Someone else may have changed or deleted it meanwhile
        if (meta?.refresh !== false && !isSignedOut(error)) void client.invalidateQueries()
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        // The server can be on this machine, which works without a network. Without an answer it has to fail, so people hear about it.
        networkMode: 'always',
        retry: (failures, error) => failures < 2 && isTemporary(error),
        refetchInterval: ({ state: { error } }) => error !== null && isTemporary(error) && RECOVERY_MS,
        // If the first load fails the page shows the error, but data already on screen stays usable
        throwOnError: (_error, query) => query.state.data === undefined,
      },
      mutations: { networkMode: 'always' },
    },
  })
  return client
}
