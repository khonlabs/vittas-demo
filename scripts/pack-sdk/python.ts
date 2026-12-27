import { join } from 'node:path'
import { PYTHON_PACKAGE, PYTHON_WHEEL, SDK_VERSION } from '@vitthas/semantics'
import { CryptoHasher, Glob, TOML } from 'bun'
import { unzipSync, zipSync } from 'fflate'
import { addToOutput, root } from './output'

/**
 * A wheel is a zip with the code as it is and three files about it, so packing one needs no Python.
 * https://packaging.python.org/en/latest/specifications/binary-distribution-format
 */
const source = join(root, 'sdks/python')
const about = `${PYTHON_PACKAGE}-${SDK_VERSION}.dist-info`

type Project = {
  name: string
  version: string
  description: string
  license: string
  'requires-python': string
  dependencies: string[]
}

const read = (file: string) => Bun.file(join(source, file)).text()

const metadata = (project: Project, readme: string) =>
  [
    'Metadata-Version: 2.4',
    `Name: ${project.name}`,
    `Version: ${project.version}`,
    `Summary: ${project.description}`,
    `License-Expression: ${project.license}`,
    'License-File: LICENSE',
    ...project.dependencies.map((dependency) => `Requires-Dist: ${dependency}`),
    `Requires-Python: ${project['requires-python']}`,
    'Description-Content-Type: text/markdown',
    '',
    readme,
  ].join('\n')

const WHEEL = `Wheel-Version: 1.0
Generator: vitthas
Root-Is-Purelib: true
Tag: py3-none-any
`

/** Python checks each file against this when it installs them. */
const record = (files: Record<string, Uint8Array>) =>
  [
    ...Object.entries(files).map(
      ([name, content]) =>
        `${name},sha256=${new CryptoHasher('sha256').update(content).digest('base64url')},${content.length}`,
    ),
    `${about}/RECORD,,\n`,
  ].join('\n')

export async function packPython() {
  const { project } = TOML.parse(await read('pyproject.toml')) as { project: Project }
  const inCode = `SDK_VERSION = "${SDK_VERSION}"`
  if (project.version !== SDK_VERSION || !(await read('src/vitthas/_version.py')).includes(inCode))
    throw new Error(`Version in sdks/python is not ${SDK_VERSION} in pyproject.toml and _version.py`)

  const encoder = new TextEncoder()
  const files: Record<string, Uint8Array> = {}
  const add = (name: string, content: string) => {
    files[name] = encoder.encode(content)
  }
  const code = await Array.fromAsync(
    new Glob(`${PYTHON_PACKAGE}/**/{*.py,py.typed}`).scan(join(source, 'src')),
  )
  for (const file of code.toSorted()) add(file, await read(`src/${file}`))
  add(`${about}/METADATA`, metadata(project, await read('README.md')))
  add(`${about}/WHEEL`, WHEEL)
  add(`${about}/licenses/LICENSE`, await Bun.file(join(root, 'LICENSE')).text())
  add(`${about}/RECORD`, record(files))
  // Without a fixed time, the same code would make another file every day
  await addToOutput(`python/${PYTHON_WHEEL}`, zipSync(files, { mtime: '2026-01-01' }), (packed) =>
    unzipSync(packed),
  )
}
