import { setTimeout as sleep } from 'node:timers/promises'

/** Items that must not take all the places together, such as those of one organization */
type Limit<Item> = { groupOf: (item: Item) => string; atOnce: number }

type Queue<Item> = {
  /** Everything that could start now, the most urgent first */
  due: () => Promise<Item[]>
  work: (item: Item) => Promise<unknown>
  atOnce: number
  /** A free place goes to the group of the first limit that has the fewest */
  limits: [Limit<Item>, ...Limit<Item>[]]
  /** How often to look for new items while others are still running */
  everyMs: number
  signal: AbortSignal
  /** Hears after each item up to when everything that was started is done */
  doneUntil: (at: number) => void
}

/** Counts how many places each group has */
function createPlaces<Item>(limits: Limit<Item>[]) {
  const counted = limits.map((limit) => ({ ...limit, taken: new Map<string, number>() }))
  return {
    /** How many the group of the first limit had before. Null when one of the groups of the item has all it may have. */
    take(item: Item) {
      const places = counted.map(({ groupOf, atOnce, taken }) => {
        const group = groupOf(item)
        return { group, atOnce, taken, before: taken.get(group) ?? 0 }
      })
      if (places.some(({ before, atOnce }) => before >= atOnce)) return null
      for (const { taken, group, before } of places) taken.set(group, before + 1)
      return places[0]!.before
    },
  }
}

/**
 * Works on many items at a time until nothing is due any more. A place that gets free is filled at once, by the group that
 * has the fewest. So items that take long hold nobody else up, however many they are and however many groups have them.
 * When one fails, the others finish before the error is thrown.
 */
export async function workThrough<Item extends { id: string }>({
  due,
  work,
  atOnce,
  limits,
  everyMs,
  signal,
  doneUntil,
}: Queue<Item>) {
  const running = new Map<string, { item: Item; startedAt: number; done: Promise<unknown> }>()
  const failures: unknown[] = []

  async function fillPlaces() {
    // What ends while the list is read can still be in it
    const started = new Set(running.keys())
    const waiting = (await due()).filter(({ id }) => !started.has(id))
    const places = createPlaces(limits)
    for (const { item } of running.values()) places.take(item)
    const next = waiting
      .flatMap((item) => {
        const before = places.take(item)
        return before === null ? [] : { item, before }
      })
      // The most urgent item still comes first among groups that have equally many
      .sort((a, b) => a.before - b.before)
      .slice(0, atOnce - running.size)
    for (const { item } of next) {
      const done = work(item)
        .catch((error) => failures.push(error))
        .finally(() => {
          running.delete(item.id)
          const stillRunning = [...running.values()].map(({ startedAt }) => startedAt)
          if (failures.length === 0) doneUntil(Math.min(Date.now(), ...stillRunning))
        })
      running.set(item.id, { item, startedAt: Date.now(), done })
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
