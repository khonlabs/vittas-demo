import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NPM_ADAPTERS, type NpmAdapter, SDK_VERSION, sdkFile } from '@vitthas/semantics'
import { $ } from 'bun'
import { build } from 'tsdown'
import workspace from '../../package.json'
import { addToOutput, root } from './output'

type Dependencies = Record<string, string>

/** `catalog:` works only inside this repository */
const resolveCatalog = (dependencies: Dependencies) =>
  Object.fromEntries(
    Object.entries(dependencies).map(([name, version]) => {
      if (version !== 'catalog:opentelemetry') return [name, version]
      return [name, (workspace.workspaces.catalogs.opentelemetry as Dependencies)[name]]
    }),
  )

const exportsOf = (extension: 'mjs' | 'cjs', types: 'd.mts' | 'd.cts') => ({
  types: `./dist/index.${types}`,
  default: `./dist/index.${extension}`,
})

/** The same as what would go to npm, and can be installed right away */
async function pack(framework: NpmAdapter) {
  const source = join(root, 'packages', `sdk-${framework}`)
  const { name, license, dependencies, peerDependencies } = await Bun.file(
    join(source, 'package.json'),
  ).json()
  const staging = await mkdtemp(join(tmpdir(), 'vitthas-sdk-'))
  try {
    await build({
      cwd: source,
      config: false,
      entry: 'src/index.ts',
      outDir: join(staging, 'dist'),
      format: ['esm', 'cjs'],
      platform: 'node',
      target: 'node22',
      dts: true,
      logLevel: 'warn',
      deps: {
        alwaysBundle: /^@vitthas\//,
        // A library someone forgot to declare fails the build here instead of breaking on the user's machine
        onlyBundle: [],
        onlyImport: Object.keys({ ...dependencies, ...peerDependencies }),
      },
    })
    await Bun.write(
      join(staging, 'package.json'),
      JSON.stringify(
        {
          name,
          version: SDK_VERSION,
          license,
          type: 'module',
          exports: { '.': { import: exportsOf('mjs', 'd.mts'), require: exportsOf('cjs', 'd.cts') } },
          files: ['dist'],
          // OpenTelemetry does not support older versions
          engines: { node: '>=22.15.0' },
          dependencies: resolveCatalog(dependencies),
          peerDependencies,
        },
        null,
        2,
      ),
    )
    await Bun.write(join(staging, 'README.md'), Bun.file(join(source, 'README.md')))
    await Bun.write(join(staging, 'LICENSE'), Bun.file(join(root, 'LICENSE')))
    const packed = join(staging, sdkFile(framework))
    await $`bun pm pack --filename ${packed} --quiet`.cwd(staging).quiet()
    await addToOutput(sdkFile(framework), await Bun.file(packed).bytes(), Bun.gunzipSync)
  } finally {
    await rm(staging, { recursive: true })
  }
}

export const packJavaScript = () => Promise.all(NPM_ADAPTERS.map(pack))
