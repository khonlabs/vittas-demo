import { afterAll, expect, test } from 'bun:test'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSpareSpace, SPARE_BYTES } from './spare-space'

const folder = await mkdtemp(join(tmpdir(), 'vittas-spare-'))
const path = join(folder, 'spare')
const spareSpace = createSpareSpace(path)
afterAll(() => rm(folder, { recursive: true }))

test('takes its space once, and says whether there was any to give back', async () => {
  expect(await spareSpace.release()).toBe(false)
  await spareSpace.take()
  const first = await stat(path)
  expect(first.size).toBe(SPARE_BYTES)
  await spareSpace.take()
  expect((await stat(path)).mtimeMs).toBe(first.mtimeMs)
  expect(await spareSpace.release()).toBe(true)
  expect(await spareSpace.release()).toBe(false)
})

test('a file that the disk had no space for is made again', async () => {
  await writeFile(path, 'only the start')
  await spareSpace.take()
  expect((await stat(path)).size).toBe(SPARE_BYTES)
})
