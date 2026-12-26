import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { SCENES } from './scenes'

const styles = await Bun.file(join(import.meta.dir, '../styles.css')).text()
const scenes = Object.entries(SCENES)

/** Every value under one of these keys, however deep. */
function valuesOf(node: unknown, key: string): unknown[] {
  if (typeof node !== 'object' || node === null) return []
  return Object.entries(node).flatMap(([name, value]) => [
    ...(name === key ? [value] : []),
    ...valuesOf(value, key),
  ])
}

test.each(scenes)('every move of the scene "%s" ends before the scene does', (_, { data }) => {
  const moves = valuesOf(data, 'k').filter((k) => Array.isArray(k) && typeof k[0] === 'object') as {
    t: number
  }[][]
  expect(moves).not.toBeEmpty()
  for (const move of moves) expect(move.at(-1)!.t).toBeLessThan(data.op)
})

test.each(scenes)('the scene "%s" only uses colors of the theme', (_, { data }) => {
  for (const paint of new Set(valuesOf(data, 'cl') as string[])) {
    const [, layer, name] = /^(?:fill|stroke)-(?:\((--l-\w+)\)|([\w-]+))$/.exec(paint)!
    expect(styles).toContain(layer ? `${layer}:` : `--color-${name}: var(--${name});`)
  }
})
