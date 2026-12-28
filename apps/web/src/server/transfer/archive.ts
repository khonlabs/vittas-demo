import { promisify } from 'node:util'
import { zstdDecompress } from 'node:zlib'
import { Decrypter, Encrypter, type Identity } from 'age-encryption'
import { createTarDecoder, createTarPacker } from 'modern-tar'
import { DamagedExportError } from '../errors'

/*
 * One export is a tar file of compressed parts, encrypted as a whole with a password.
 * Both formats are standards, so people can open it without Vittas: `age -d export.tar.age | tar x`.
 */

/** scrypt needs 128 MB of memory for this, for a second. The default needs twice as much, which is a lot for a small server. */
const SCRYPT_WORK_FACTOR = 17
/** What the `age` command uses, for files that someone encrypted again with it */
const MAX_WORK_FACTOR = 18

/** Several times what the largest part of an export has. Someone could make a small file that takes all memory when it is opened. */
const MAX_PART_BYTES = 128 * 1024 * 1024

export type Entry = { name: string; bytes: Uint8Array }

const decompress = promisify(zstdDecompress)

/** The rows of one part of a table */
export const unpack = ({ bytes }: Entry) =>
  decompress(bytes, { maxOutputLength: MAX_PART_BYTES }).catch(() => {
    throw new DamagedExportError()
  })

/** Reads the entries only as fast as the archive is downloaded. */
export function sealArchive(password: string, entries: AsyncIterable<Entry>) {
  const { readable, controller } = createTarPacker()
  const pack = async () => {
    for await (const { name, bytes } of entries) {
      const writer = controller.add({ name, size: bytes.length }).getWriter()
      await writer.write(bytes)
      await writer.close()
    }
    controller.finalize()
  }
  pack().catch((error) => controller.error(error))
  const encrypter = new Encrypter()
  encrypter.setScryptWorkFactor(SCRYPT_WORK_FACTOR)
  encrypter.setPassphrase(password)
  return encrypter.encrypt(readable)
}

/** A file says itself how much memory its password takes, and could ask for 1 GB */
const withinReach: Identity = {
  unwrapFileKey([stanza]) {
    if (Number(stanza?.args[2]) > MAX_WORK_FACTOR) throw new DamagedExportError()
    return null
  },
}

/** Fails at once when the password is wrong, and at the end when a part of the file is missing or was changed. */
export async function openArchive(password: string, file: ReadableStream<Uint8Array>) {
  const decrypter = new Decrypter()
  // Asked in this order, so the password is only tried on a file that is within reach
  decrypter.addIdentity(withinReach)
  decrypter.addPassphrase(password)
  const archive = await decrypter.decrypt(file)
  return readEntries(archive)
}

async function* readEntries(archive: ReadableStream<Uint8Array>): AsyncGenerator<Entry, void, void> {
  const entries = archive.pipeThrough(createTarDecoder()).getReader()
  const next = async () => {
    const { done, value } = await entries.read()
    if (done) return null
    if (value.header.size > MAX_PART_BYTES) throw new DamagedExportError()
    return { name: value.header.name, bytes: await new Response(value.body).bytes() }
  }
  try {
    while (true) {
      const entry = await next().catch(() => {
        throw new DamagedExportError()
      })
      if (!entry) return
      yield entry
    }
  } finally {
    await entries.cancel().catch(() => {})
  }
}
