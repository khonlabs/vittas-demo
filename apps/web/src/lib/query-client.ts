import { MutationCache, type Query, QueryCache, QueryClient } from '@tanstack/react-query'
import { isSignedOut, isTemporary } from './api-error'

declare module '@tanstack/react-query' {
  interface Register {
    mutationMeta: {
      /** False when no page shows what it changes, or when the whole page loads again after it */
      refresh?: false
    }
  }
}

/** How soon to ask again after the server could not answer. People wait for it, and many tabs ask at once. */
export const RECOVERY_MS = 15_000

type Read<Data> = { state: { data: Data | undefined; error: Error | null } }

/** An answer such as that something does not exist is final, unless the page still shows what was there before */
const shouldAskAgain = ({ state: { data, error } }: Read<unknown>) =>
  error !== null && (data !== undefined || isTemporary(error))

/**
 * Reads again every so often, and soon after it failed. Without an interval it only does the latter, or the page would
 * stay behind until someone reloads it.
 */
export const readEvery =
  <Data>(interval: (data: Data | undefined) => number | false) =>
  (query: Read<Data>) => {
    const every = interval(query.state.data)
    if (!shouldAskAgain(query)) return every
    return every === false ? RECOVERY_MS : Math.min(every, RECOVERY_MS)
  }

/** When the oldest data on the page is from, while reading it again fails. Null while everything is up to date. */
export function behindSince(client: QueryClient) {
  const behind = client
    .getQueryCache()
    .findAll({ type: 'active', predicate: ({ state }) => state.error !== null && state.data !== undefined })
  return behind.length > 0 ? Math.min(...behind.map(({ state }) => state.dataUpdatedAt)) : null
}

/** Asks again for what a page could not open without. True once the server has answered all of it. */
export async function readMissing(client: QueryClient) {
  const predicate = (query: Query) => query.state.data === undefined && shouldAskAgain(query)
  await client.refetchQueries({ predicate })
  return client.getQueryCache().findAll({ predicate }).length === 0
}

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
        refetchInterval: readEvery(() => false),
        // If the first load fails the page shows the error, but data already on screen stays usable
        throwOnError: (_error, query) => query.state.data === undefined,
      },
      mutations: { networkMode: 'always' },
    },
  })
  return client
}
