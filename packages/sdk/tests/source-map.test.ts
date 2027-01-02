import { expect, test } from 'bun:test'
import { SourceMap } from 'node:module'
import { findOriginals, type Position } from '../src/source-map'

/** All at once, without the pauses */
function find(mappings: string, positions: Position[]) {
  const bytes = Buffer.from(mappings)
  const slices = findOriginals(bytes, [0, bytes.length], positions)
  for (;;) {
    const { done, value } = slices.next()
    if (done) return value
  }
}

/** A real build of a file, with several lines and names */
async function build(minify: boolean) {
  const { outputs } = await Bun.build({
    entrypoints: [`${import.meta.dir}/../src/original-frames.ts`],
    sourcemap: 'external',
    minify,
    target: 'node',
  })
  const map = await outputs.find(({ kind }) => kind === 'sourcemap')!.json()
  const code = await outputs[0]!.text()
  return { map, lines: code.split('\n') }
}

test.each([true, false])('finds the same places as Node.js, with minify %p', async (minify) => {
  const { map, lines } = await build(minify)
  const known = new SourceMap(map)
  const positions = lines.flatMap((text, line) =>
    Array.from({ length: Math.ceil(text.length / 7) }, (_, step) => ({ line, column: step * 7 })),
  )
  expect(positions.length).toBeGreaterThan(200)
  const found = find(map.mappings, positions.toReversed()).toReversed()
  const expected = positions.map(({ line, column }) => {
    const entry = known.findEntry(line, column)
    // Node.js goes back to a line before when this one has nothing
    if (!('originalSource' in entry) || entry.generatedLine !== line) return undefined
    return {
      source: map.sources.indexOf(entry.originalSource),
      line: entry.originalLine,
      column: entry.originalColumn,
    }
  })
  expect(found).toEqual(expected)
})

test('mappings that are cut off or empty find nothing, and still end', () => {
  const positions = [{ line: 5, column: 0 }]
  for (const mappings of ['', ';;', 'AAgggggggggggg', '\u{1F600},!!'])
    expect(find(mappings, positions)).toEqual([undefined])
})
