/**
 * Checks that every path in the repository also works on macOS and Windows. Their disks take two names that differ
 * only in case for the same file, so a clone would keep one of them, and Windows refuses some names altogether.
 *
 *   bun run names:check
 */
import { join } from 'node:path'
import { $ } from 'bun'

/** Windows keeps these for devices, whatever comes after the first dot */
const DEVICE = /^(?:aux|con|nul|prn|com[1-9]|lpt[1-9])(?:\.|$)/i
const REFUSED = /[<>:"|?*\\\p{Cc}]|[. ]$/u
/** Windows stops at 260 characters unless it is told otherwise, and the folder of the clone takes some of them */
const MAX_LENGTH = 180

/** `a/b/c.ts` is in the folders `a` and `a/b`, whose names count too */
const withFolders = (file: string) =>
  file.split('/').map((_, index, parts) => parts.slice(0, index + 1).join('/'))

const files = (await $`git ls-files -z`.cwd(join(import.meta.dir, '..')).text()).split('\0').filter(Boolean)
const paths = [...new Set(files.flatMap(withFolders))]
const same = Map.groupBy(paths, (path) => path.normalize('NFC').toLowerCase())

const problems = [
  ...[...same.values()]
    .filter((group) => group.length > 1)
    .map((group) => `${group.join(' and ')} are the same file on macOS and Windows`),
  ...paths
    .filter((path) => {
      const name = path.slice(path.lastIndexOf('/') + 1)
      return DEVICE.test(name) || REFUSED.test(name)
    })
    .map((path) => `${path} has a name that Windows refuses`),
  ...files
    .filter((file) => file.length > MAX_LENGTH)
    .map((file) => `${file} is longer than ${MAX_LENGTH} characters, which can be too long for Windows`),
]
if (problems.length > 0) {
  console.error(problems.map((problem) => `- ${problem}`).join('\n'))
  process.exit(1)
}
console.log(`Every name works on macOS and Windows. Checked ${files.length} files.`)
