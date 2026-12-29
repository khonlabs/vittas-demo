import { cp, rm } from 'node:fs/promises'
import { SDK_VERSION } from '@vittas/semantics'
import { buildDotnet, indexDotnet, packDotnet } from './dotnet'
import { indexGo, packGo } from './go'
import { buildJava, indexJava, packJava } from './java'
import { packJavaScript } from './javascript'
import { output, published } from './output'
import { indexPhp, packPhp } from './php'
import { packPython } from './python'

/**
 * Makes the files that install the SDK in an app. The trace receiver serves them at `/sdk`.
 *
 * Apps lock what they installed by its checksum, so a published file must stay available and never change.
 * `packages/sdk/published` keeps them all, and every build serves them next to the current version.
 *
 *   bun scripts/pack-sdk/main.ts          runs with every build of `ingest`
 *   bun scripts/pack-sdk/main.ts --keep   adds the current version to the published files, before a release
 */
const isRelease = process.argv.includes('--keep')
if (isRelease) await Promise.all([buildJava(), buildDotnet()])

await rm(output, { recursive: true, force: true })
await cp(published, output, { recursive: true })
await Promise.all([packJavaScript(), packGo(), packDotnet(), packJava(), packPhp(), packPython()])
if (isRelease) await cp(output, published, { recursive: true })
// These change with every version, so they are made again each time
await Promise.all([indexGo(), indexDotnet(), indexJava(), indexPhp()])
console.log(`SDK ${SDK_VERSION} is ready to serve from ${output}`)
