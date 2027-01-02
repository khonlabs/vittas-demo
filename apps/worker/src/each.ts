import type { JobContext } from './job'

type Options<Item> = {
  work: (item: Item) => Promise<unknown>
  atOnce?: number
  /** How many there are in all, when only those with something new are in the list */
  outOf?: number
  /** What the log says when `work` fails for an item, and which one it was */
  failure: string
  about: (item: Item) => Record<string, unknown>
}

/**
 * Does the same work for each project, organization, rule or sample. A problem with one is logged and does not stop the others.
 * When it fails for every one, it throws the first problem, because then it is not about one of them and the job itself doesn't work.
 */
export async function each<Item>(
  { log, signal }: Pick<JobContext, 'log' | 'signal'>,
  items: Item[],
  { work, atOnce = 1, outOf = items.length, failure, about }: Options<Item>,
) {
  const left = items.values()
  const failures: unknown[] = []
  const workThroughThem = async () => {
    for (const item of left) {
      if (signal.aborted) return
      try {
        await work(item)
      } catch (error) {
        if (signal.aborted) return
        log.error(failure, { ...about(item), error })
        failures.push(error)
      }
    }
  }
  await Promise.all(Array.from({ length: atOnce }, workThroughThem))
  if (failures.length > 0 && failures.length >= outOf) throw failures[0]
}
