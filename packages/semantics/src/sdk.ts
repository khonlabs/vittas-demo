import type { KnownFramework } from './frameworks'

/**
 * The version of the SDK that the Connect page installs. It has nothing to do with the version of Vittas.
 * Raise it with the first change after a release. Packing the SDK fails if a published version changes.
 */
export const SDK_VERSION = '0.13.0'

/** Frameworks whose adapter is an npm package */
export const NPM_ADAPTERS = [
  'elysia',
  'nestjs',
  'hono',
  'express',
  'fastify',
  'koa',
  'nextjs',
  'tanstack-start',
] as const satisfies KnownFramework[]

export type NpmAdapter = (typeof NPM_ADAPTERS)[number]

/** Frameworks whose adapter is a Go module */
export const GO_ADAPTERS = ['gin', 'echo', 'fiber', 'chi', 'mux', 'http'] as const satisfies KnownFramework[]

export type GoAdapter = (typeof GO_ADAPTERS)[number]

/** Frameworks whose adapter is in the Python package */
export const PYTHON_ADAPTERS = ['fastapi', 'django', 'flask'] as const satisfies KnownFramework[]

export type PythonAdapter = (typeof PYTHON_ADAPTERS)[number]

/** Frameworks with a Vittas adapter. The others use standard OpenTelemetry. */
export const ADAPTERS = [
  ...NPM_ADAPTERS,
  ...GO_ADAPTERS,
  ...PYTHON_ADAPTERS,
  'spring',
  'laravel',
  'aspnet',
] as const satisfies KnownFramework[]

export type Adapter = (typeof ADAPTERS)[number]

/** The trace receiver serves this file at `/sdk/<file name>`, next to the files of every older version */
export const sdkFile = (adapter: NpmAdapter) => `vittas-${adapter}-${SDK_VERSION}.tgz`

/** The module of the SDK for Go. Each adapter is a module inside it. */
export const GO_MODULE = 'github.com/khonlabs/vittas-poc/sdks/go'
export const goPackage = (adapter: GoAdapter) => `${GO_MODULE}/vittas${adapter}`

/** The coordinates of the SDK for Spring Boot in a Maven repository */
export const MAVEN_GROUP = 'io.github.khonlabs'
export const MAVEN_ARTIFACT = 'vittas-spring-boot-starter'

/** The SDK for Python, which the receiver serves at `/sdk/python/<file name>`. Its name is given by the rules of Python. */
export const PYTHON_PACKAGE = 'vittas'
export const PYTHON_WHEEL = `${PYTHON_PACKAGE}-${SDK_VERSION}-py3-none-any.whl`

/** The SDK for Laravel in a repository of Composer */
export const COMPOSER_PACKAGE = 'vittas/laravel'

/** The SDK for ASP.NET Core in a feed of NuGet, which the receiver serves at `/sdk/nuget/index.json` */
export const NUGET_PACKAGE = 'KhonLabs.Vittas.AspNetCore'

/** Starts the version of an app that does not say which commit it runs. The rest is made from its code, as in `build a1b2c3d`. */
export const BUILD_PREFIX = 'build '
