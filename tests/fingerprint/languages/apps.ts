import { join } from 'node:path'
import { $ } from 'bun'

export const SDKS = join(import.meta.dir, '../../../sdks')
export const WORK = join(import.meta.dir, '.work')

export type Language = 'go' | 'python' | 'java' | 'php' | 'dotnet'

type App = {
  language: Language
  /** Folders with its code. Later ones add to the ones before. */
  sources: string[]
  /** Runs in the folder that the app is installed in */
  build: (root: string) => Promise<unknown>
  command: string[]
  env?: Record<string, string>
  /** An endless recursion ends the whole process in these languages, so nothing is sent */
  skipped?: string[]
}

const DOTNET = 'mcr.microsoft.com/dotnet/sdk:10.0'

/** The settings of the app that its container has to know */
const PASSED_ON = [
  'PORT',
  'DATABASE',
  'UPSTREAM_URL',
  'SLOW_URL',
  'CLOSED_URL',
  'OTEL_EXPORTER_OTLP_ENDPOINT',
  'OTEL_EXPORTER_OTLP_HEADERS',
  'OTEL_SERVICE_NAME',
  'OTEL_RESOURCE_ATTRIBUTES',
]

/** What .NET needs to download packages from a container, also behind a proxy with its own certificate */
const DOWNLOADS = Object.entries(process.env)
  .filter(([name]) => /^(?:https?|no)_proxy$/i.test(name))
  .flatMap(([name]) => ['-e', name])
const CERTIFICATES = process.env.SSL_CERT_FILE
  ? ['-v', `${process.env.SSL_CERT_FILE}:/certificates.crt:ro`, '-e', 'SSL_CERT_FILE=/certificates.crt']
  : []

/** Java finds the SDK only among installed packages, and this folder is removed afterwards */
const MAVEN = `-Dmaven.repo.local=${join(WORK, 'maven')}`

const buildGo = (root: string) =>
  $`go mod tidy && go build -p 2 -o api .`.cwd(root).env({ ...process.env, GOFLAGS: '-mod=mod' })

export const APPS: Record<string, App> = {
  gin: {
    language: 'go',
    sources: ['go-services', 'gin'],
    build: buildGo,
    command: ['./api'],
    skipped: ['category-loop'],
  },
  /** Its services know nothing of Vittas, and every error goes through one function that answers */
  chi: {
    language: 'go',
    sources: ['go-services', 'chi'],
    build: async (root) => {
      for (const path of new Bun.Glob('go-services/**/*.go').scanSync({ cwd: import.meta.dir })) {
        const file = Bun.file(join(root, path.replace('go-services/', '')))
        await file.write(
          (await file.text()).replaceAll(/^.*(?:defer vittas\.Trace|sdks\/go\/vittas").*\n/gm, ''),
        )
      }
      await buildGo(root)
    },
    command: ['./api'],
    skipped: ['category-loop'],
  },
  fastapi: {
    language: 'python',
    sources: ['fastapi'],
    // Without this, uv installs the SDK that it built the last time
    build: (root) => $`uv sync --quiet --refresh-package vittas`.cwd(root),
    command: ['sh', '-c', 'exec .venv/bin/uvicorn shop.main:app --port $PORT --log-level warning'],
  },
  spring: {
    language: 'java',
    sources: ['spring'],
    build: async (root) => {
      await $`mvn -q -B ${MAVEN} -DskipTests install`.cwd(join(SDKS, 'java'))
      await $`mvn -q -B ${MAVEN} package`.cwd(root)
    },
    command: ['java', '-Xmx300m', '-jar', 'target/shop.jar'],
  },
  laravel: {
    language: 'php',
    sources: ['laravel'],
    build: (root) =>
      $`composer install --quiet --no-interaction`
        .cwd(root)
        .env({ ...process.env, COMPOSER_ALLOW_SUPERUSER: '1' }),
    command: ['sh', '-c', 'exec php -S 127.0.0.1:$PORT -t public public/index.php'],
    env: {
      APP_KEY: `base64:${Buffer.alloc(32).toString('base64')}`,
      APP_ENV: 'production',
      APP_DEBUG: 'false',
      LOG_CHANNEL: 'stderr',
      CACHE_STORE: 'array',
      SESSION_DRIVER: 'array',
      DB_CONNECTION: 'pgsql',
    },
    skipped: ['category-loop'],
  },
  aspnet: {
    language: 'dotnet',
    sources: ['aspnet'],
    build: (root) =>
      $`docker run --rm --network host ${DOWNLOADS} ${CERTIFICATES} -e DOTNET_CLI_TELEMETRY_OPTOUT=1 -v ${SDKS}:/sdks -v ${join(WORK, 'nuget')}:/root/.nuget -v ${root}:${root} -w ${root} ${DOTNET} dotnet publish -c Release -o out --nologo -v q`,
    command:
      `docker run --rm --network host -v ./out:/app -w /app ${PASSED_ON.map((name) => `-e ${name}`).join(' ')} ${DOTNET} dotnet Shop.dll`.split(
        ' ',
      ),
    skipped: ['category-loop'],
  },
}
