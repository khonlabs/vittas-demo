import { scrypt, type ScryptOptions } from 'node:crypto'
import { promisify } from 'node:util'
import { chacha20poly1305 } from '@noble/ciphers/chacha.js'
import { type Identity, type Recipient, Stanza } from 'age-encryption'
import { DamagedExportError } from '../errors'
import { createQueue } from './queue'

/*
 * How `age` protects a file with a password: scrypt makes a key from it, and that key encrypts the one of the file.
 * The library can do the same, but nobody else would get an answer from this server while its scrypt runs.
 */

/** Needs 128 MB of memory for about half a second. The default of `age` needs twice as much, which is a lot for a small server. */
const WORK_FACTOR = 17
/** What the `age` command uses, for files that someone encrypted again with it. A file could ask for much more. */
const MAX_WORK_FACTOR = 18

const TYPE = 'scrypt'
const LABEL = Buffer.from('age-encryption.org/v1/scrypt')
const SALT_BYTES = 16
/** A file key of 16 bytes, and 16 more that show whether the password was right */
const BODY_BYTES = 32
const BLOCK_SIZE = 8

const derive = promisify<string, Uint8Array, number, ScryptOptions, Buffer>(scrypt)

/** One at a time in the whole process, so many passwords at once don't take all of its memory */
const inTurn = createQueue()

/** Encrypts and decrypts the key of one file. Its nonce is always the same, because no two files have the same salt. */
async function cipherFrom(password: string, salt: Uint8Array, workFactor: number) {
  const cost = 2 ** workFactor
  // scrypt takes half of this limit. Without one, it stops at 32 MB.
  const options = { cost, blockSize: BLOCK_SIZE, parallelization: 1, maxmem: 256 * cost * BLOCK_SIZE }
  const key = await inTurn(() => derive(password, Buffer.concat([LABEL, salt]), 32, options))
  return chacha20poly1305(key, new Uint8Array(12))
}

/** Locks a file with a password */
export const passwordRecipient = (password: string): Recipient => ({
  async wrapFileKey(fileKey) {
    const salt = crypto.getRandomValues(Buffer.alloc(SALT_BYTES))
    const cipher = await cipherFrom(password, salt, WORK_FACTOR)
    const unpadded = salt.toString('base64').replaceAll('=', '')
    return [new Stanza([TYPE, unpadded, String(WORK_FACTOR)], cipher.encrypt(fileKey))]
  },
})

/** Opens it again. The library says that a file can't be opened when this finds no key. */
export const passwordIdentity = (password: string): Identity => ({
  async unwrapFileKey([stanza, ...others]) {
    if (stanza?.args[0] !== TYPE) return null
    const salt = Buffer.from(stanza.args[1] ?? '', 'base64')
    const workFactor = Number(stanza.args[2])
    const isSound =
      others.length === 0 &&
      salt.length === SALT_BYTES &&
      stanza.body.length === BODY_BYTES &&
      Number.isInteger(workFactor) &&
      workFactor > 0 &&
      workFactor <= MAX_WORK_FACTOR
    if (!isSound) throw new DamagedExportError()
    const cipher = await cipherFrom(password, salt, workFactor)
    try {
      return cipher.decrypt(stanza.body)
    } catch {
      return null
    }
  },
})
