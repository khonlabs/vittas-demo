import { setTimeout as sleep } from 'node:timers/promises'
import { type ClickHouse, isDiskFull, isInvalidData, type TelemetryRows } from '@vittas/clickhouse'
import type { Logger } from '@vittas/runtime'
import { rowsTooLarge } from '../limits'
import type { HeldBytes } from './held-bytes'

type Table = keyof TelemetryRows
/** A row as the text that will be sent, so its size is known exactly and a batch can end after any of them */
type Line = { projectId: string; table: Table; json: string; bytes: number }

/** The UI starts from requests. Writing them last means every request in the list can be opened in full. */
const BEFORE_REQUESTS = ['spans', 'exceptions', 'logs', 'metric_points'] as const

/** Around 10,000 rows, which is worth it for ClickHouse. A larger batch would need more memory on its way. */
const MAX_BATCH_BYTES = 8 * 1024 * 1024
const FIRST_RETRY_MS = 500
const MAX_RETRY_MS = 5_000
const WARNING_INTERVAL_MS = 60_000

/**
 * Writes large batches one at a time, because ClickHouse has to merge new files after every INSERT.
 * When the database does not answer, it holds the same batch and retries until it works. The pipeline limits how much can pile up in memory.
 */
export class BatchWriter {
  #queue: Line[] = []
  #writing: Promise<void> | null = null
  readonly #giveUp = new AbortController()

  constructor(
    private readonly clickhouse: Pick<ClickHouse, 'insertLines'>,
    private readonly log: Logger,
    /** Has every row from when it is added until it is stored */
    private readonly held: HeldBytes,
  ) {}

  /** Rows of some of the tables. A trace fills three of them, and logs and metrics one each. Takes all of them, or none when they are too large. */
  add(projectId: string, rows: Partial<TelemetryRows>, maxBytes = Number.POSITIVE_INFINITY) {
    const lines: Line[] = []
    let total = 0
    for (const table of [...BEFORE_REQUESTS, 'requests'] as const)
      for (const row of rows[table] ?? []) {
        const json = JSON.stringify(row)
        const bytes = Buffer.byteLength(json)
        total += bytes
        if (total > maxBytes) throw rowsTooLarge()
        lines.push({ projectId, table, json, bytes })
      }
    for (const line of lines) this.#queue.push(line)
    this.held.add(projectId, total)
  }

  /** Starts writing everything that is waiting. When already writing, returns the current round. */
  flush() {
    this.#writing ??= this.#writeAll().finally(() => {
      this.#writing = null
    })
    return this.#writing
  }

  /** Writes what is left within the given time */
  async close(graceMs: number) {
    const timer = setTimeout(() => this.#giveUp.abort(), graceMs)
    do await this.flush()
    while (this.#queue.length > 0)
    clearTimeout(timer)
  }

  async #writeAll() {
    while (this.#queue.length > 0) {
      const batch = this.#nextBatch()
      const stored = await this.#write(batch)
      if (!stored) {
        const lost = Object.groupBy([...batch, ...this.#queue], ({ table }) => table)
        this.log.error('Stopped before ClickHouse came back, waiting data was lost', {
          requests: lost.requests?.length ?? 0,
          logs: lost.logs?.length ?? 0,
          metricPoints: lost.metric_points?.length ?? 0,
        })
        this.#release(batch)
        this.#release(this.#queue)
        this.#queue = []
        return
      }
      this.#release(batch)
    }
  }

  #release(lines: Line[]) {
    for (const { projectId, bytes } of lines) this.held.add(projectId, -bytes)
  }

  #nextBatch() {
    let bytes = 0
    let size = 0
    while (size < this.#queue.length && bytes < MAX_BATCH_BYTES) bytes += this.#queue[size++]!.bytes
    return this.#queue.splice(0, size)
  }

  /** False when the process had to stop before the write worked */
  async #write(batch: Line[]) {
    const lines = Object.groupBy(batch, ({ table }) => table)
    // The same token on every retry, so a batch that was written but whose answer was lost is not counted twice
    const token = crypto.randomUUID()
    const insert = (table: Table) =>
      this.#insert(
        table,
        (lines[table] ?? []).map(({ json }) => json),
        token,
      )
    const since = Date.now()
    let warnedAt = 0
    for (let failures = 0; !this.#giveUp.signal.aborted; failures++) {
      try {
        await Promise.all(BEFORE_REQUESTS.map(insert))
        await insert('requests')
        if (failures > 0) this.log.info('Writing to ClickHouse works again', { waitedMs: Date.now() - since })
        return true
      } catch (error) {
        if (Date.now() - warnedAt >= WARNING_INTERVAL_MS) {
          warnedAt = Date.now()
          this.log.warn(
            isDiskFull(error)
              ? 'The disk is full, so nothing is stored until there is space again'
              : 'Cannot write to ClickHouse, retrying until it works',
            { error },
          )
        }
        const delay = Math.min(FIRST_RETRY_MS * 2 ** failures, MAX_RETRY_MS)
        await sleep(delay, undefined, { signal: this.#giveUp.signal }).catch(() => {})
      }
    }
    return false
  }

  /** Rows the database rejects are found by splitting in half and then skipped, so one row never loses or blocks the whole batch */
  async #insert(table: Table, lines: string[], token: string) {
    try {
      await this.clickhouse.insertLines(table, lines, { token, signal: this.#giveUp.signal })
    } catch (error) {
      if (!isInvalidData(error)) throw error
      if (lines.length === 1) {
        this.log.error('ClickHouse rejected this row, skipping it', { table, error })
        return
      }
      const middle = lines.length >> 1
      await this.#insert(table, lines.slice(0, middle), `${token}a`)
      await this.#insert(table, lines.slice(middle), `${token}b`)
    }
  }
}
