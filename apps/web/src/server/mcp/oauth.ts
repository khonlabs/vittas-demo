import { cimd, type CimdOptions } from '@better-auth/cimd'
import { fetchClientMetadataResource } from '@better-auth/cimd/node'
import { mcp } from '@better-auth/mcp'
import type { GrantType } from '@better-auth/oauth-provider'
import type { Database } from '@vitthas/postgres'
import type { BetterAuthPlugin } from 'better-auth'
import { createAuthMiddleware } from 'better-auth/api'
import { symmetricDecrypt } from 'better-auth/crypto'
import { jwt, type JwtOptions } from 'better-auth/plugins'

/** The one permission an assistant can ask for. What it can read is decided by the membership of its user. */
export const READ_SCOPE = 'read'
const SCOPES = [READ_SCOPE, 'offline_access']
/** Access always comes from a user, never from an assistant on its own */
const GRANT_TYPES: GrantType[] = ['authorization_code', 'refresh_token']

/** Pages can't read the signed query that the provider adds to these two, so the API passes it on. */
export const SIGN_IN_PATH = '/api/assistant-requests/sign-in'
export const CONSENT_PATH = '/api/assistant-requests/consent'

type GetKeys = NonNullable<NonNullable<JwtOptions['adapter']>['getJwks']>

/**
 * Signing keys are encrypted with VITTHAS_SECRET. After the secret changes, the old ones can't sign anything,
 * so they are left out. Better Auth then makes a new one, and assistants get a new token by themselves.
 */
const usableKeys =
  (db: Database): GetKeys =>
  async ({ context }) => {
    const keys = await db.query.jwks.findMany()
    const usable = await Promise.all(
      keys.map(({ privateKey }) =>
        symmetricDecrypt({ key: context.secretConfig, data: JSON.parse(privateKey) }).then(
          () => true,
          () => false,
        ),
      ),
    )
    return keys.flatMap(({ alg, crv, ...key }, i) =>
      usable[i] ? [{ ...key, alg: alg ?? undefined, crv: crv ?? undefined }] : [],
    ) as Awaited<ReturnType<GetKeys>>
  }

/**
 * An access token lasts an hour. Without a refresh token, the user would have to allow the assistant again after that.
 * The standard doesn't let a server ask for `offline_access`, and many assistants only ask for what the server names.
 * So every assistant gets the same answer here, whatever it asked for.
 */
const stayConnected = {
  id: 'stay-connected',
  hooks: {
    before: [
      {
        matcher: ({ path }) => path === '/oauth2/register',
        handler: createAuthMiddleware(async () => ({
          context: {
            body: { scope: SCOPES.join(' '), grant_types: GRANT_TYPES },
          },
        })),
      },
      {
        matcher: ({ path }) => path === '/oauth2/authorize',
        handler: createAuthMiddleware(async () => ({ context: { query: { scope: SCOPES.join(' ') } } })),
      },
    ],
  },
} satisfies BetterAuthPlugin

type OAuthOptions = {
  mcpUrl: string
  /** Reads the document in which an assistant describes itself. It never connects to a private address. */
  fetchClientMetadata?: CimdOptions['fetchClientMetadataResource']
}

/** Lets AI assistants ask a user for access with OAuth, the way the MCP standard describes. */
export const oauthPlugins = (
  db: Database,
  { mcpUrl, fetchClientMetadata = fetchClientMetadataResource }: OAuthOptions,
) => [
  jwt({
    jwt: { issuer: new URL(mcpUrl).origin },
    // Only for assistants. The web app itself keeps using its cookie.
    disableSettingJwtHeader: true,
    adapter: { getJwks: usableKeys(db) },
  }),
  mcp({
    resource: mcpUrl,
    loginPage: SIGN_IN_PATH,
    consentPage: CONSENT_PATH,
    scopes: SCOPES,
    grantTypes: GRANT_TYPES,
    // There is one resource, and the user allows it. A list per assistant would stop working when PUBLIC_URL changes.
    enforcePerClientResources: false,
    // Most assistants still introduce themselves this way. It gives access to nothing until a user allows it.
    allowDynamicClientRegistration: true,
    allowUnauthenticatedClientRegistration: true,
    clientRegistrationDefaultApplicationType: 'infer',
    // Assistants introduce themselves, so no user has to create or edit one
    clientPrivileges: () => false,
    // Everyone who uses the same assistant shares the addresses of its company. The defaults are for one person.
    rateLimit: { register: { window: 60, max: 30 }, token: { window: 60, max: 120 } },
  }),
  cimd({ fetchClientMetadataResource: fetchClientMetadata, metadataProfile: 'mcp-2026-07-28' }),
  stayConnected,
]
