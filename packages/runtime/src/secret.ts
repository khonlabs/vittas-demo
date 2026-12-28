import { randomBytes, randomUUID } from 'node:crypto'
import { link, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Env } from './env'

type SecretEnv = Pick<Env, 'VITTAS_SECRET' | 'SECRET_FILE'>

/** Undefined when there is no file. A disk that was full at the first start could leave an empty one. */
async function savedSecret(path: string) {
  try {
    return (await readFile(path, 'utf8')).trim()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

/** Reads the main secret of the system, used to sign cookies and encrypt secrets in the database */
export async function readSecret({ VITTAS_SECRET, SECRET_FILE }: SecretEnv) {
  const secret = VITTAS_SECRET ?? (await savedSecret(SECRET_FILE))
  if (!secret) throw new Error(`No secret found at ${SECRET_FILE}. Run migrate first, or set VITTAS_SECRET.`)
  return secret
}

/** Generates the secret on the first install, so users do not have to. Later runs always keep it. */
export async function ensureSecret({ VITTAS_SECRET, SECRET_FILE }: SecretEnv) {
  if (VITTAS_SECRET) return
  const saved = await savedSecret(SECRET_FILE)
  if (saved) return
  if (saved === '') await rm(SECRET_FILE)
  await mkdir(dirname(SECRET_FILE), { recursive: true })
  const draft = `${SECRET_FILE}.${randomUUID()}`
  try {
    await writeFile(draft, randomBytes(32).toString('base64url'), { mode: 0o600, flush: true })
    // Only a complete file gets the name. Unlike a rename, it never replaces the one of another start at the same moment.
    await link(draft, SECRET_FILE)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  } finally {
    await rm(draft, { force: true })
  }
}

const IV_BYTES = 12

/** Encrypts secrets that have to be read back, such as API keys and the SMTP password (AES-256-GCM) */
export async function createSealer(secret: string) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), 'HKDF', false, [
    'deriveKey',
  ])
  const key = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(),
      // Part of the key and not a name. Another value makes every saved password unreadable, also in an export.
      info: new TextEncoder().encode('vitthas/seal/v1'),
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
  return {
    async seal(text: string) {
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
      const encrypted = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv },
        key,
        new TextEncoder().encode(text),
      )
      return Buffer.concat([iv, new Uint8Array(encrypted)]).toString('base64url')
    },
    async open(sealed: string) {
      const bytes = new Uint8Array(Buffer.from(sealed, 'base64url'))
      const iv = bytes.subarray(0, IV_BYTES)
      const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, bytes.subarray(IV_BYTES))
      return new TextDecoder().decode(decrypted)
    },
  }
}
export type Sealer = Awaited<ReturnType<typeof createSealer>>
