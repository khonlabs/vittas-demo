import { randomBytes } from 'node:crypto'
import { open, rm, stat } from 'node:fs/promises'

const MB = 1_000_000
export const SPARE_BYTES = 200 * MB

/**
 * A file that only takes space, on the same disk as the databases.
 * Once other programs have filled the disk, neither database can write the little that it takes to delete something.
 * Giving this space back is what lets Vittas help itself.
 */
export type SpareSpace = {
  /** Gives the space back. False when there was none. */
  release(): Promise<boolean>
  /** Takes the space, unless it already has it */
  take(): Promise<void>
}

export function createSpareSpace(path: string): SpareSpace {
  const sizeOf = async () => (await stat(path).catch(() => null))?.size ?? 0
  return {
    async release() {
      const had = (await sizeOf()) > 0
      await rm(path, { force: true })
      return had
    },
    async take() {
      if ((await sizeOf()) === SPARE_BYTES) return
      const file = await open(path, 'w')
      try {
        // Some file systems store equal bytes in no space at all
        for (let written = 0; written < SPARE_BYTES; written += MB) await file.write(randomBytes(MB))
      } finally {
        await file.close()
      }
    },
  }
}
