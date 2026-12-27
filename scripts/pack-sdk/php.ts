import { join } from 'node:path'
import { COMPOSER_PACKAGE, SDK_VERSION } from '@vitthas/semantics'
import { Glob, semver } from 'bun'
import { unzipSync, type Zippable, zipSync } from 'fflate'
import { addToOutput, output, root } from './output'

/**
 * One file for each version and a list of them become a repository of Composer, so `composer require` works
 * with the receiver. https://getcomposer.org/doc/05-repositories.md#composer
 */
const source = join(root, 'sdks/php')
const folder = `composer/${COMPOSER_PACKAGE}`

/** Where git keeps `packages/sdk/published` */
const PUBLISHED = 'https://raw.githubusercontent.com/khonlabs/vitthas-demo/main/packages/sdk/published'

/** What an app needs from the package */
const FILES = new Glob('{src,config}/**/*.php')

/** What only our own tests need */
const FOR_TESTS = ['require-dev', 'autoload-dev', 'scripts', 'config']

const read = (file: string) => Bun.file(join(source, file)).text()

const withoutKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)))

export async function packPhp() {
  const { name, ...about } = JSON.parse(await read('composer.json'))
  if (name !== COMPOSER_PACKAGE) throw new Error(`sdks/php/composer.json is not for ${COMPOSER_PACKAGE}`)
  if (!(await read('src/Internal/Send/Sdk.php')).includes(`VERSION = '${SDK_VERSION}'`))
    throw new Error(`VERSION in sdks/php/src/Internal/Send/Sdk.php is not ${SDK_VERSION}`)
  const zip: Zippable = {}
  const add = (file: string, content: string) => {
    zip[file] = new TextEncoder().encode(content)
  }
  const files = (await Array.fromAsync(FILES.scan(source))).toSorted()
  for (const file of [...files, 'README.md']) add(file, await read(file))
  const manifest = { name, version: SDK_VERSION, ...withoutKeys(about, FOR_TESTS) }
  add('composer.json', `${JSON.stringify(manifest, null, 4)}\n`)
  add('LICENSE', await Bun.file(join(root, 'LICENSE')).text())
  // Without a fixed time, the same code would make another file every day
  await addToOutput(`${folder}/${SDK_VERSION}.zip`, zipSync(zip, { mtime: '2026-01-01' }), (packed) =>
    unzipSync(packed),
  )
}

/** Tells Composer which versions there are, and how to check what it downloads */
export async function indexPhp() {
  const packed = await Array.fromAsync(new Glob(`${folder}/*.zip`).scan(output))
  const versions = await Promise.all(
    packed.map(async (file) => {
      const content = await Bun.file(join(output, file)).bytes()
      const manifest = JSON.parse(new TextDecoder().decode(unzipSync(content)['composer.json']))
      // Composer accepts only a full address here, and tries it after the mirror below, which is the receiver
      const dist = { type: 'zip', url: `${PUBLISHED}/${file}`, shasum: Bun.SHA1.hash(content, 'hex') }
      return { ...manifest, dist } as { version: string }
    }),
  )
  const byVersion = versions
    .toSorted((one, other) => semver.order(one.version, other.version))
    .map((manifest) => [manifest.version, manifest])
  await Bun.write(
    join(output, 'composer/packages.json'),
    JSON.stringify({
      packages: { [COMPOSER_PACKAGE]: Object.fromEntries(byVersion) },
      // Only in here, Composer adds the address of the receiver by itself
      mirrors: [{ 'dist-url': '/sdk/composer/%package%/%prettyVersion%.zip', preferred: true }],
    }),
  )
}
