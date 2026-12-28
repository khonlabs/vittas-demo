import type { JobContext } from './job'

type Options<Item> = {
  work: (item: Item) => Promise<unknown>
  atOnce?: number
  /** What the log says when `work` fails for an item, and which one it was */
  failure: string
  about: (item: Item) => Record<string, unknown>
}

/** Does the same work for each project, organization, rule or sample. A problem with one is logged and does not stop the others. */
export async function each<Item>(
  { log, signal }: Pick<JobContext, 'log' | 'signal'>,
  items: Item[],
  { work, atOnce = 1, failure, about }: Options<Item>,
) {
  const left = items.values()
  const workThroughThem = async () => {
    for (const item of left) {
      if (signal.aborted) return
      try {
        await work(item)
      } catch (error) {
        if (!signal.aborted) log.error(failure, { ...about(item), error })
      }
    }
  }
  await Promise.all(Array.from({ length: atOnce }, workThroughThem))
}
