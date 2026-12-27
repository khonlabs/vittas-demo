import { Decrypter, Encrypter } from 'age-encryption'
import { createTarDecoder, createTarPacker } from 'modern-tar'
import { DamagedExportError } from '../errors'

/*
 * One export is a tar file of compressed parts, encrypted as a whole with a password.
 * Both formats are standards, so people can open it without Vitthas: `age -d export.tar.age | tar x`.
 */

/** scrypt needs 128 MB of memory for this, for a second. The default needs twice as much, which is a lot for a small server. */
const SCRYPT_WORK_FACTOR = 17

export type Entry = { name: string; bytes: Uint8Array }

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

/** Fails at once when the password is wrong, and at the end when a part of the file is missing or was changed. */
export async function openArchive(password: string, file: ReadableStream<Uint8Array>) {
  const decrypter = new Decrypter()
  decrypter.addPassphrase(password)
  const archive = await decrypter.decrypt(file)
  return readEntries(archive)
}

async function* readEntries(archive: ReadableStream<Uint8Array>): AsyncGenerator<Entry, void, void> {
  const entries = archive.pipeThrough(createTarDecoder()).getReader()
  const next = async () => {
    const { done, value } = await entries.read()
    return done ? null : { name: value.header.name, bytes: await new Response(value.body).bytes() }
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
