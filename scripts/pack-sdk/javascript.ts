import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { NPM_ADAPTERS, type NpmAdapter, SDK_VERSION, sdkFile } from '@vittas/semantics'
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

/** A source file, or one for each condition, such as another file for the browser */
type Entry = string | Record<string, string>

const builtFrom = (source: string) => ({
  import: { types: `./dist/${nameOf(source)}.d.mts`, default: `./dist/${nameOf(source)}.mjs` },
  require: { types: `./dist/${nameOf(source)}.d.cts`, default: `./dist/${nameOf(source)}.cjs` },
})
const nameOf = (source: string) => basename(source, '.ts')

const sourcesOf = (entry: Entry) => (typeof entry === 'string' ? [entry] : [...new Set(Object.values(entry))])

/** `default` comes last, so what it stands for is written in its place */
const exportsOf = (entry: Entry) => {
  if (typeof entry === 'string') return builtFrom(entry)
  const { default: usual, ...conditions } = entry
  return {
    ...Object.fromEntries(Object.entries(conditions).map(([name, source]) => [name, builtFrom(source)])),
    ...builtFrom(usual!),
  }
}

/** Files that the package loads by a name of its own, such as `#tanstack-start-entry` */
const importsOf = (imports: Record<string, string>) =>
  Object.fromEntries(Object.entries(imports).map(([name, source]) => [name, builtFrom(source)]))

/** The same as what would go to npm, and can be installed right away */
async function pack(framework: NpmAdapter) {
  const source = join(root, 'packages', `sdk-${framework}`)
  const { name, license, dependencies, exports, imports, peerDependencies } = await Bun.file(
    join(source, 'package.json'),
  ).json()
  const staging = await mkdtemp(join(tmpdir(), 'vittas-sdk-'))
  try {
    await build({
      cwd: source,
      config: false,
      entry: [...sourcesOf(exports['.']), ...Object.values<string>(imports ?? {})],
      outDir: join(staging, 'dist'),
      format: ['esm', 'cjs'],
      platform: 'node',
      target: 'node22',
      dts: true,
      logLevel: 'warn',
      deps: {
        alwaysBundle: /^@vittas\//,
        // The build of the app may put a file of its own there
        neverBundle: Object.keys(imports ?? {}),
        // A library someone forgot to declare fails the build here instead of breaking on the user's machine
        onlyBundle: [],
        onlyImport: Object.keys({ ...dependencies, ...peerDependencies, ...imports }),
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
          exports: { '.': exportsOf(exports['.']) },
          imports: imports && importsOf(imports),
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
