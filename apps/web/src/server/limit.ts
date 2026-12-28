type Count = { times: number; until: number }

/**
 * Lets something happen so many times for each key, such as an IP address, and then no more until the time is over.
 * The counts are in memory, because the web app is one process.
 */
export function createLimit(times: number, perMs: number) {
  const counts = new Map<string, Count>()
  return function allows(key: string) {
    const now = Date.now()
    // All of them last equally long, so the first ones are the oldest
    for (const [old, { until }] of counts) {
      if (until > now) break
      counts.delete(old)
    }
    const count = counts.get(key) ?? { times: 0, until: now + perMs }
    counts.set(key, count)
    count.times++
    return count.times <= times
  }
}
