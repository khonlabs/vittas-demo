import { afterAll, beforeAll, expect, test } from 'bun:test'
import { copyFile, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInstallation, type Installation, setUp } from './installation'

const OPERATIONS = join(import.meta.dir, '../../docs/wiki/operations.md')
const BACKUP = ['vittas.sql', 'vittas.secret']

/** The commands that people copy from the wiki, so the test does exactly what they do */
async function documentedCommands() {
  const [, backups] = (await readFile(OPERATIONS, 'utf8')).split('\n## Backups\n')
  const [backup, restore] = [...backups!.matchAll(/^```sh\n(.*?)^```/gms)].map(([, script]) => script!)
  return { backup: backup!, restore: restore! }
}

let old: Installation
let other: Installation
beforeAll(async () => {
  old = await createInstallation({ name: 'vittas-backup-old', webPort: 3392, ingestPort: 3393 })
  other = await createInstallation({ name: 'vittas-backup-new', webPort: 3394, ingestPort: 3395 })
  await Promise.all([old, other].map(({ compose }) => compose('up', '--detach', '--wait', 'web')))
}, 180_000)
afterAll(async () => {
  await old.remove()
  await other.remove()
}, 60_000)

const backupOf = ({ folder }: Installation) =>
  Promise.all(BACKUP.map((file) => readFile(join(folder, file), 'utf8')))
const projectsOf = async ({ api }: Installation, cookie: string) =>
  (await api<{ name: string }[]>('/projects', { cookie })).data.map(({ name }) => name)

test('the backup in the wiki brings back everything, also where another Vittas already has data', async () => {
  const { backup, restore } = await documentedCommands()
  const { cookie } = await setUp(old, { project: 'Shop' })
  await Bun.write(join(old.folder, 'backup.sh'), backup)
  await old.sh('sh backup.sh')

  await setUp(other, { email: 'other@example.com', project: 'Blog' })
  for (const file of BACKUP) await copyFile(join(old.folder, file), join(other.folder, file))
  await other.sh(restore)
  await other.compose('up', '--detach', '--wait', 'web')

  // The cookie is signed with the secret, so this also proves that the secret is the one of the backup
  expect(await projectsOf(other, cookie)).toEqual(['Shop'])
})

test('a night in which something is down leaves the last good backup as it was', async () => {
  const good = await backupOf(old)
  for (const service of ['postgres', 'web']) {
    await old.compose('stop', service)
    expect((await old.sh('sh backup.sh').nothrow()).exitCode).not.toBe(0)
    expect(await backupOf(old)).toEqual(good)
    await old.compose('up', '--detach', '--wait', service)
  }
  expect(await readdir(old.folder)).toContain('vittas.sql')
})

test('a backup that was cut off replaces nothing when it is restored', async () => {
  const { restore } = await documentedCommands()
  const { cookie } = await setUp(other, { email: 'later@example.com', project: 'Later' })
  const dump = await readFile(join(old.folder, 'vittas.sql'), 'utf8')
  await Bun.write(join(other.folder, 'vittas.sql'), dump.slice(0, dump.length / 2))
  expect((await other.sh(restore).nothrow()).exitCode).not.toBe(0)
  await other.compose('up', '--detach', '--wait', 'web')
  expect(await projectsOf(other, cookie)).toEqual(['Later'])
})
