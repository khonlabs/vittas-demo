import { isLoopback } from '@vittas/core/link'
import { type Adapter, FRAMEWORKS } from '@vittas/semantics'

/** Stands in for the real key when it can't be shown, because a key is only visible once. */
export const KEY_PLACEHOLDER = 'vt_YOUR_API_KEY'

export type Setup = Adapter | 'standard'

type Connection = { endpoint: string; apiKey?: string }

const EVERY_DEPLOY = `
# Change this with every deploy, so you can tell which version a problem started in
OTEL_RESOURCE_ATTRIBUTES=service.version=1.0.0`

/** How an app says that it is not on the machine of a developer. */
const IN_PRODUCTION = {
  TypeScript: 'NODE_ENV=production',
  Go: 'APP_ENV=production',
  Python: 'APP_ENV=production',
  Java: 'the profile production',
  PHP: 'APP_ENV=production',
  '.NET': 'ASPNETCORE_ENVIRONMENT=Production',
}

/** The Vittas SDK finds the version by itself, and one that nobody changes would hide it. */
const ownVersion = (adapter: Adapter) => `
# New code shows up as a deploy by itself, in a container or with ${IN_PRODUCTION[FRAMEWORKS[adapter].language]}.
# To name a version yourself, set this with every deploy
# OTEL_RESOURCE_ATTRIBUTES=service.version=1.0.0`

/** Standard OpenTelemetry variables. They work with the Vittas SDK and with the SDK of any language. */
export const envFile = (setup: Setup, { endpoint, apiKey = KEY_PLACEHOLDER }: Connection) =>
  `OTEL_SERVICE_NAME=my-api
OTEL_EXPORTER_OTLP_ENDPOINT=${endpoint}
OTEL_EXPORTER_OTLP_HEADERS=x-vittas-key=${apiKey}
${setup === 'standard' ? EVERY_DEPLOY : ownVersion(setup)}`

/** Sends an empty batch, so the address and key can be checked without putting fake data in the project. */
export const testCommand = ({ endpoint, apiKey = KEY_PLACEHOLDER }: Connection) =>
  `curl -i ${endpoint}/v1/traces -H "x-vittas-key: ${apiKey}" -H "content-type: application/json" -d "{}"`

/**
 * The key is a secret of the CI, because what is copied here ends up in a repository.
 * The receiver refuses a report with more than 500 files, such as after a merge.
 */
export const reportCommand = (endpoint: string) =>
  `jq -n \\
  --arg version "$(git rev-parse --short=7 HEAD)" \\
  --arg commit "$(git rev-parse HEAD)" \\
  --arg message "$(git log -1 --format=%s)" \\
  --arg author "$(git log -1 --format=%an)" \\
  --arg files "$(git diff --name-only HEAD~1 HEAD | head -n 500)" \\
  '{service: "my-api", $version, $commit, $message, $author, filesChanged: ($files | split("\\n"))}' |
  curl --fail-with-body --retry 5 ${endpoint}/v1/deploys -d @- \\
    -H "x-vittas-key: $VITTAS_API_KEY" -H "content-type: application/json"`

/** An address that an app in Docker can't reach. */
export const isLocal = (endpoint: string) => isLoopback(new URL(endpoint).hostname)
