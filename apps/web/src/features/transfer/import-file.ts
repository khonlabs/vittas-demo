import { api } from '~/lib/api'
import { ApiError, isTemporary, isTooLarge } from '~/lib/api-error'

const KB = 1024

/** Has room for what the file says about itself */
const START_BYTES = 512 * KB
const PART_BYTES = 8 * 1024 * KB
/** Fits in every reverse proxy. nginx refuses more than 1 MB until someone changes that. */
const SMALL_PART_BYTES = 512 * KB

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** An upload can take an hour, and a short break in the connection should not end it. The server ignores a part that it has already. */
async function persistently<T>(
  call: () => Promise<T>,
  waits = [1000, 2000, 5000, 10_000, 20_000],
): Promise<T> {
  try {
    return await call()
  } catch (error) {
    const [next, ...rest] = waits
    if (next === undefined || !isTemporary(error)) throw error
    await wait(next)
    return persistently(call, rest)
  }
}

const cut = (file: File, from: number, to: number) => new File([file.slice(from, to)], 'part')

export const openFile = (file: File, password: string, organization?: string) =>
  api.openImport(password, cut(file, 0, START_BYTES), organization)

/** In parts, because reverse proxies refuse or cut off one long upload. It ends when the server says that the import has. */
export async function importFile(id: string, file: File, onSent: (bytes: number) => void) {
  let size = PART_BYTES
  for (let sent = 0, part = 0; sent < file.size;) {
    try {
      const { state } = await persistently(() => api.sendImportPart(id, part, cut(file, sent, sent + size)))
      if (state === 'failed') break
    } catch (error) {
      if (!isTooLarge(error) || size === SMALL_PART_BYTES) throw error
      size = SMALL_PART_BYTES
      continue
    }
    part++
    sent = Math.min(sent + size, file.size)
    onSent(sent)
  }
  await persistently(() => api.finishImport(id))
  while (true) {
    const status = await persistently(() => api.importStatus(id))
    if (status.state === 'done') return status
    if (status.state === 'failed') throw new ApiError(422, status.detail)
    await wait(1000)
  }
}
