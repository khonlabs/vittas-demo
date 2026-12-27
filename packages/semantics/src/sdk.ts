import type { KnownFramework } from './frameworks'

/**
 * The version of the SDK that the Connect page installs. It has nothing to do with the version of Vitthas.
 * Raise it with the first change after a release. Packing the SDK fails if a published version changes.
 */
export const SDK_VERSION = '0.8.0'

/** Frameworks whose adapter is an npm package */
export const NPM_ADAPTERS = [
  'elysia',
  'nestjs',
  'hono',
  'express',
  'fastify',
  'koa',
] as const satisfies KnownFramework[]

export type NpmAdapter = (typeof NPM_ADAPTERS)[number]

/** Frameworks whose adapter is a Go module */
export const GO_ADAPTERS = ['gin', 'echo', 'fiber', 'chi'] as const satisfies KnownFramework[]

export type GoAdapter = (typeof GO_ADAPTERS)[number]

/** Frameworks with a Vitthas adapter. The others use standard OpenTelemetry. */
export const ADAPTERS = [
  ...NPM_ADAPTERS,
  ...GO_ADAPTERS,
  'spring',
  'laravel',
] as const satisfies KnownFramework[]

export type Adapter = (typeof ADAPTERS)[number]

/** The trace receiver serves this file at `/sdk/<file name>`, next to the files of every older version */
export const sdkFile = (adapter: NpmAdapter) => `vitthas-${adapter}-${SDK_VERSION}.tgz`

/** The module of the SDK for Go. Each adapter is a module inside it. */
export const GO_MODULE = 'github.com/khonlabs/vitthas-demo/sdks/go'
export const goPackage = (adapter: GoAdapter) => `${GO_MODULE}/vitthas${adapter}`

/** The coordinates of the SDK for Spring Boot in a Maven repository */
export const MAVEN_GROUP = 'io.github.khonlabs'
export const MAVEN_ARTIFACT = 'vitthas-spring-boot-starter'

/** The SDK for Laravel in a repository of Composer */
export const COMPOSER_PACKAGE = 'vitthas/laravel'

/** Starts the version of an app that does not say which commit it runs. The rest is made from its code, as in `build a1b2c3d`. */
export const BUILD_PREFIX = 'build '
