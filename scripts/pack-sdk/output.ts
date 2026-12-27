import { join } from 'node:path'
import { SDK_VERSION } from '@vitthas/semantics'

export const root = join(import.meta.dir, '../..')
/** What the receiver serves at `/sdk` */
export const output = join(root, 'apps/ingest/dist/sdk')
/** Every file of every version that was released */
export const published = join(root, 'packages/sdk/published')

type Content = Uint8Array<ArrayBuffer> | string

/**
 * A published version keeps its original file. Packing it again only proves that the source has not changed since.
 *
 * @param unpack what to compare, because a tool that packs the same content can give other bytes in its next version
 */
export async function addToOutput(
  file: string,
  content: Content,
  unpack: (packed: Uint8Array<ArrayBuffer>) => unknown = (packed) => packed,
) {
  const target = Bun.file(join(output, file))
  if (!(await target.exists())) return Bun.write(target, content)
  const packed = typeof content === 'string' ? new TextEncoder().encode(content) : content
  if (!Bun.deepEquals(unpack(packed), unpack(await target.bytes())))
    throw new Error(
      `${file} has changed since ${SDK_VERSION} was published. Raise SDK_VERSION in packages/semantics/src/sdk.ts.`,
    )
}
