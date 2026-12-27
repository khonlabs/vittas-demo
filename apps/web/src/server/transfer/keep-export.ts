import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { findMigrations } from './scratch'
import { createUsedInstallation, download } from './test-installation'

/*
 * Keeps an export of this version of the data in `fixtures`, so the tests prove that every later version can still import it.
 *
 *   bun run export:keep           adds a file when the tables changed since the last one
 *   bun run export:keep --check   only fails when that file is missing
 */

const { postgres, clickhouse } = findMigrations()
const lastIn = async (folder: string) => (await readdir(folder)).toSorted().at(-1)!.split('_')[0]
const name = `${await lastIn(postgres)}-${await lastIn(clickhouse)}.tar.age`
const kept = Bun.file(join(import.meta.dir, 'fixtures', name))

if (await kept.exists()) console.info(`${name} is kept already`)
else if (process.argv.includes('--check')) {
  console.error(`${name} is missing. Run \`bun run export:keep\` and merge the file it adds.`)
  process.exit(1)
} else {
  await using installation = await createUsedInstallation(Date.parse('2026-12-01T12:00:00Z'))
  await kept.write((await download(installation.as(installation.cookie))).file)
  console.info(`Added ${name}`)
}
