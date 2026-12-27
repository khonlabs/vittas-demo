import { MAVEN_ARTIFACT, MAVEN_GROUP, SDK_VERSION } from '@vitthas/semantics'
import { isLocal } from '../snippets'
import type { GuideStep, Snippet } from './step'

/** Maven refuses to download without HTTPS, except from its own machine and from what its settings allow. */
const allowHttp = (repository: string): Snippet => ({
  title: '~/.m2/settings.xml',
  code: `<settings>
  <mirrors>
    <!-- Without it, Maven refuses an address without HTTPS -->
    <mirror>
      <id>vitthas</id>
      <mirrorOf>vitthas</mirrorOf>
      <url>${repository}</url>
      <blocked>false</blocked>
    </mirror>
  </mirrors>
</settings>`,
})

const pom = (repository: string): Snippet => ({
  title: 'pom.xml',
  code: `<repositories>
  <repository>
    <id>vitthas</id>
    <url>${repository}</url>
  </repository>
</repositories>

<!-- Next to your other dependencies -->
<dependency>
  <groupId>${MAVEN_GROUP}</groupId>
  <artifactId>${MAVEN_ARTIFACT}</artifactId>
  <version>${SDK_VERSION}</version>
</dependency>`,
})

/** Means the same in Kotlin and in Groovy, so it fits both kinds of build file. */
const gradle = (repository: string, isHttp: boolean): Snippet => ({
  title: 'build.gradle.kts or build.gradle',
  code: `repositories {
    mavenCentral()
    maven {
        url = uri("${repository}")${isHttp ? '\n        setAllowInsecureProtocol(true)' : ''}
    }
}

dependencies {
    implementation("${MAVEN_GROUP}:${MAVEN_ARTIFACT}:${SDK_VERSION}")
}`,
})

/** The starter finds everything by itself, so there is nothing to add to the code. */
export function springGuide(endpoint: string): GuideStep[] {
  const repository = `${endpoint}/sdk/maven`
  const isHttp = endpoint.startsWith('http:')
  return [
    {
      title: 'Add the SDK to your build',
      note: 'For Spring Boot 3.5 and later. Your code stays as it is.',
      snippets: {
        Maven: [...(isHttp && !isLocal(endpoint) ? [allowHttp(repository)] : []), pom(repository)],
        Gradle: [gradle(repository, isHttp)],
      },
    },
  ]
}
