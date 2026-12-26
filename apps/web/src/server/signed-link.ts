import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Auth } from './auth'
import { LinkExpiredError } from './errors'

const ID_BYTES = 16

/** A link for one purpose never works for another. */
type Purpose = 'invitation' | 'share'

export type Signer = Awaited<ReturnType<typeof linkSigner>>

/**
 * Makes links that open without signing in: the ID of a row, followed by a signature from VITTHAS_SECRET.
 * So the same link can be copied again at any time, and nothing in the database can stand in for a link.
 */
export async function linkSigner(auth: Auth, purpose: Purpose) {
  const { secret } = await auth.$context
  const signatureOf = (id: Buffer) => createHmac('sha256', secret).update(purpose).update(id).digest()
  return {
    tokenOf(uuid: string) {
      const id = Buffer.from(uuid.replaceAll('-', ''), 'hex')
      return Buffer.concat([id, signatureOf(id)]).toString('base64url')
    },
    idOf(token: string) {
      const bytes = Buffer.from(token, 'base64url')
      const id = bytes.subarray(0, ID_BYTES)
      const signature = bytes.subarray(ID_BYTES)
      const expected = signatureOf(id)
      if (signature.length !== expected.length || !timingSafeEqual(signature, expected))
        throw new LinkExpiredError()
      return id.toString('hex')
    },
  }
}
