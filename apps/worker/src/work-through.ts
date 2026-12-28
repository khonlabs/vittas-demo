import { setTimeout as sleep } from 'node:timers/promises'

type Queue<Item> = {
  /** Everything that could start now, the most urgent first */
  due: () => Promise<Item[]>
  work: (item: Item) => Promise<unknown>
  atOnce: number
  /** Items that must not take all the places together, such as those of one organization */
  groupOf: (item: Item) => string
  atOncePerGroup: number
  /** How often to look for new items while others are still running */
  everyMs: number
  signal: AbortSignal
}

/**
 * Works on many items at a time until nothing is due any more. A place that gets free is filled at once, and each group has
 * only some of them, so items that take long hold nobody else up. When one fails, the others finish before the error is thrown.
 */
export async function workThrough<Item extends { id: string }>({
  due,
  work,
  atOnce,
  groupOf,
  atOncePerGroup,
  everyMs,
  signal,
}: Queue<Item>) {
  const running = new Map<string, { group: string; done: Promise<unknown> }>()
  const failures: unknown[] = []

  async function fillPlaces() {
    // What ends while the list is read can still be in it
    const started = new Set(running.keys())
    for (const item of await due()) {
      if (running.size >= atOnce) return
      const group = groupOf(item)
      const inGroup = [...running.values()].filter((task) => task.group === group).length
      if (started.has(item.id) || inGroup >= atOncePerGroup) continue
      const done = work(item)
        .catch((error) => failures.push(error))
        .finally(() => running.delete(item.id))
      running.set(item.id, { group, done })
    }
  }

  const mayStart = () => !signal.aborted && failures.length === 0
  while (true) {
    const wasRunning = running.size > 0
    if (mayStart()) await fillPlaces().catch((error) => failures.push(error))
    if (running.size > 0)
      await Promise.race([sleep(everyMs), ...[...running.values()].map(({ done }) => done)])
    // Others can wait for what ended while the list was read, and they were not in it yet
    else if (!wasRunning || !mayStart()) break
  }
  if (failures.length > 0) throw failures[0]
}
