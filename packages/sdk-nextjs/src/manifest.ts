import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { safely } from '@vittas/sdk'
import { buildFolder } from './next'

/** Reads a file that `next build` wrote. `next dev` adds to it whenever it builds another page, so only a build is remembered. */
export function manifestReader<T, R>(path: string, read: (content: T) => R): () => R | undefined {
  let known: { value: R | undefined } | undefined
  const load = () => {
    const folder = buildFolder()
    if (!folder) return undefined
    try {
      return read(JSON.parse(readFileSync(join(folder, path), 'utf8')) as T)
    } catch {
      // Another version may keep it elsewhere
      return undefined
    }
  }
  return () => {
    if (known) return known.value
    const value = safely(load)
    if (process.env.NODE_ENV === 'production') known = { value }
    return value
  }
}
