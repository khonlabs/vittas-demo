import { dirname, join } from 'node:path'
import { NUGET_PACKAGE, SDK_VERSION } from '@vittas/semantics'
import { $, Glob, semver } from 'bun'
import { unzipSync, type Zippable, zipSync } from 'fflate'
import { addToOutput, output, root } from './output'

/**
 * What `dotnet pack` built becomes a feed of NuGet. Files for each version and a list of them are all that it needs, next to
 * the address of the feed, which the receiver adds. https://learn.microsoft.com/nuget/api/package-base-address-resource
 */
const project = join(root, 'sdks/dotnet')
/** NuGet asks for packages in small letters */
const name = NUGET_PACKAGE.toLowerCase()
const folder = `nuget/${name}`

/** Needs .NET, so only the image and a release do it */
export const buildDotnet = () => $`dotnet pack src --nologo --verbosity quiet`.cwd(project)

/** NuGet has no place for them, and they show whether a published version has changed */
async function sources() {
  const files = await Array.fromAsync(new Glob('src/**/*.{cs,csproj}').scan(project))
  const zip: Zippable = {}
  for (const file of [...files.filter((file) => !/\/(?:bin|obj)\//.test(file)), 'README.md'].toSorted())
    zip[file] = await Bun.file(join(project, file)).bytes()
  // Without a fixed time, the same code would make another file every day
  return zipSync(zip, { mtime: '2026-01-01' })
}

export async function packDotnet() {
  const file = Bun.file(join(project, `package/${NUGET_PACKAGE}.${SDK_VERSION}.nupkg`))
  if (!(await file.exists())) {
    console.warn(
      `Without sdks/dotnet/package/${NUGET_PACKAGE}.${SDK_VERSION}.nupkg, apps cannot install the SDK for .NET from here. See docs/wiki/development.md.`,
    )
    return
  }
  const packed = await file.bytes()
  const target = `${folder}/${SDK_VERSION}/${name}`
  await addToOutput(`${target}.${SDK_VERSION}.sources.zip`, await sources(), (zip) => unzipSync(zip))
  // Another version of .NET compiles the same code to other bytes, so only the sources are compared
  await addToOutput(`${target}.${SDK_VERSION}.nupkg`, packed, () => null)
  await addToOutput(
    `${target}.nuspec`,
    new Uint8Array(unzipSync(packed)[`${NUGET_PACKAGE}.nuspec`]!),
    () => null,
  )
}

/** Tells NuGet which versions there are */
export async function indexDotnet() {
  const packed = await Array.fromAsync(new Glob(`${folder}/*/*.nupkg`).scan(output))
  if (packed.length === 0) return
  const versions = packed.map((file) => dirname(file).slice(folder.length + 1)).toSorted(semver.order)
  await Bun.write(join(output, folder, 'index.json'), JSON.stringify({ versions }))
  // `dotnet add package` asks each source about every package, and stops when one of them has no such list
  const items = versions.map((version) => ({ catalogEntry: { id: NUGET_PACKAGE, version, listed: true } }))
  const page = { lower: versions[0], upper: versions.at(-1), count: items.length, items }
  await Bun.write(
    join(output, 'nuget/registration', name, 'index.json'),
    JSON.stringify({ count: 1, items: [page] }),
  )
}
