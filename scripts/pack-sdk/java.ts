import { dirname, join } from 'node:path'
import { MAVEN_ARTIFACT, MAVEN_GROUP, SDK_VERSION } from '@vitthas/semantics'
import { $, Glob, semver } from 'bun'
import { unzipSync } from 'fflate'
import { addToOutput, output, root } from './output'

/** What Maven built becomes a Maven repository, which Gradle reads as well. */
const project = join(root, 'sdks/java')
const target = join(project, 'starter/target')
const artifact = `maven/${MAVEN_GROUP.replaceAll('.', '/')}/${MAVEN_ARTIFACT}`

/** Needs Java and Maven, so only the image and a release do it */
export const buildJava = () =>
  $`mvn --batch-mode --quiet --projects starter -Dmaven.test.skip=true clean package`.cwd(project)

export async function packJava() {
  const name = `${MAVEN_ARTIFACT}-${SDK_VERSION}`
  const jar = Bun.file(join(target, `${name}.jar`))
  if (!(await jar.exists())) {
    console.warn(
      `Without sdks/java/starter/target/${name}.jar, apps cannot install the SDK for Java from here. See docs/wiki/development.md.`,
    )
    return
  }
  const add = async (file: string, built: string, unpack?: Parameters<typeof addToOutput>[2]) =>
    addToOutput(`${artifact}/${SDK_VERSION}/${file}`, await Bun.file(join(target, built)).bytes(), unpack)
  await add(`${name}.pom`, 'published-pom.xml')
  await add(`${name}-sources.jar`, `${name}-sources.jar`, (packed) => unzipSync(packed))
  // Another version of Java compiles the same code to other bytes, so only the sources are compared
  await add(`${name}.jar`, `${name}.jar`, () => null)
}

/** Tells Maven which versions there are, and how to check what it downloads */
export async function indexJava() {
  const packed = await Array.fromAsync(new Glob(`${artifact}/*/*.pom`).scan(output))
  if (packed.length === 0) return
  const versions = packed.map((file) => dirname(file).slice(artifact.length + 1)).toSorted(semver.order)
  await Bun.write(
    join(output, artifact, 'maven-metadata.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>
<metadata>
  <groupId>${MAVEN_GROUP}</groupId>
  <artifactId>${MAVEN_ARTIFACT}</artifactId>
  <versioning>
    <release>${versions.at(-1)}</release>
    <versions>
${versions.map((version) => `      <version>${version}</version>`).join('\n')}
    </versions>
  </versioning>
</metadata>
`,
  )
  for await (const file of new Glob(`${artifact}/**/*.{jar,pom,xml}`).scan(output)) {
    const content = await Bun.file(join(output, file)).bytes()
    await Bun.write(join(output, `${file}.sha1`), Bun.SHA1.hash(content, 'hex'))
  }
}
