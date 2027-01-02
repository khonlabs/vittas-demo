/** A project may hold this many times as much as it leaves free */
const TIMES_FREE = 16

/**
 * Counts everything that is in memory for a project: requests on their way, spans that wait for their trace, and rows that wait for ClickHouse.
 *
 * One project alone gets nearly all of the ceiling. With several that send too much, less is free, so each of them may hold less until all have
 * equal parts. Something always stays free for a project that held nothing before, and nothing is reserved for those that are silent.
 */
export class HeldBytes {
  #total = 0
  readonly #ofProject = new Map<string, number>()

  constructor(private readonly ceiling: number) {}

  get total() {
    return this.#total
  }

  of(projectId: string) {
    return this.#ofProject.get(projectId) ?? 0
  }

  /** Less than zero gives back what is no longer held */
  add(projectId: string, bytes: number) {
    this.#total += bytes
    const held = this.of(projectId) + bytes
    if (held === 0) this.#ofProject.delete(projectId)
    else this.#ofProject.set(projectId, held)
  }

  hasRoom(projectId: string, bytes: number) {
    const free = this.ceiling - this.#total - bytes
    return this.of(projectId) + bytes <= free * TIMES_FREE
  }
}
