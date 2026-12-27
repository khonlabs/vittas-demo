import { dirname, join, relative } from 'node:path'
import { GO_MODULE, SDK_VERSION } from '@vitthas/semantics'
import { Glob, semver } from 'bun'
import { unzipSync, type Zippable, zipSync } from 'fflate'
import { addToOutput, output, root } from './output'

/**
 * Every module becomes the files that a Go module proxy serves, so `go get` works with the receiver as its proxy.
 * https://go.dev/ref/mod#goproxy-protocol
 */
const source = join(root, 'sdks/go')
const version = `v${SDK_VERSION}`

/** What only our own tests need */
const FOR_TESTS = /_test\.go$|(?:^|\/)testdata\/|^internal\/testkit\/|(?:^|\/)go\.sum$/

const read = (file: string) => Bun.file(join(source, file)).text()

/** Inside the repository a module uses the code next to it, and apps get the same version from the receiver */
function publishedModFile(content: string, folder: string) {
  const uses = content.match(RegExp(`^\\s*(?:require )?${GO_MODULE} (?<version>\\S+)`, 'm'))?.groups?.version
  if (folder !== '.' && uses !== version) throw new Error(`${folder}/go.mod uses ${uses} and not ${version}`)
  return `${content.replace(/^replace .*\n/gm, '').trimEnd()}\n`
}

async function pack(folder: string, files: string[]) {
  const name = folder === '.' ? GO_MODULE : `${GO_MODULE}/${folder}`
  const mod = publishedModFile(await read(join(folder, 'go.mod')), folder)
  const zip: Zippable = {}
  const add = (file: string, content: string) => {
    zip[`${name}@${version}/${file}`] = new TextEncoder().encode(content)
  }
  for (const file of files) add(relative(folder, file), await read(file))
  add('go.mod', mod)
  add('LICENSE', await Bun.file(join(root, 'LICENSE')).text())
  const base = `go/${name}/@v/${version}`
  await addToOutput(`${base}.mod`, mod)
  // Without a fixed time, the same code would make another file every day
  await addToOutput(`${base}.zip`, zipSync(zip, { mtime: '2026-01-01' }), (packed) => unzipSync(packed))
}

export async function packGo() {
  if (!(await read('internal/core/runtime.go')).includes(`Version = "${SDK_VERSION}"`))
    throw new Error(`Version in sdks/go/internal/core/runtime.go is not ${SDK_VERSION}`)
  const files = (await Array.fromAsync(new Glob('**/*').scan(source))).filter((file) => !FOR_TESTS.test(file))
  const folders = files.filter((file) => /(?:^|\/)go\.mod$/.test(file)).map(dirname)
  /** A module leaves out the modules inside it */
  const moduleOf = (file: string) => folders.find((folder) => file.startsWith(`${folder}/`)) ?? '.'
  const byModule = Object.groupBy(files, moduleOf)
  await Promise.all(Object.entries(byModule).map(([folder, inside = []]) => pack(folder, inside)))
}

/** Tells `go` which versions there are */
export async function indexGo() {
  const packed = await Array.fromAsync(new Glob('go/**/@v/*.mod').scan(output))
  const byFolder = Object.groupBy(packed, dirname)
  for (const [folder, files = []] of Object.entries(byFolder)) {
    const versions = files.map((file) => file.slice(folder.length + 1, -'.mod'.length)).toSorted(semver.order)
    await Bun.write(join(output, folder, 'list'), `${versions.join('\n')}\n`)
    for (const known of versions) {
      await Bun.write(join(output, folder, `${known}.info`), JSON.stringify({ Version: known }))
    }
  }
}
