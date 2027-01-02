import { drizzleAdapter } from '@better-auth/drizzle-adapter/relations-v2'
import { PASSWORD_LENGTH } from '@vittas/contracts'
import { type Database, schema } from '@vittas/postgres'
import { createLogger } from '@vittas/runtime'
import { betterAuth } from 'better-auth'
import { CLIENT_ADDRESS_HEADER } from './client-address'
import { oauthPlugins } from './mcp/oauth'
import { trustedOrigins } from './origin'
import { endPasswordResets } from './queries/password-reset'

const log = createLogger('web')

type AuthOptions = {
  secret: string
  publicUrl?: string
  /** Where AI assistants connect. Without it, they can't ask for access. */
  mcpUrl?: string
  fetchClientMetadata?: Parameters<typeof oauthPlugins>[1]['fetchClientMetadata']
}

export const createAuth = (db: Database, { secret, publicUrl, mcpUrl, fetchClientMetadata }: AuthOptions) =>
  betterAuth({
    secret,
    // Assistants need links with one fixed address, even when nobody set PUBLIC_URL
    baseURL: mcpUrl ? new URL(mcpUrl).origin : publicUrl,
    basePath: '/api/auth',
    plugins: mcpUrl ? oauthPlugins(db, { mcpUrl, fetchClientMetadata }) : [],
    // The JWT plugin would hand out a token to anyone with a cookie, and nothing here needs one
    disabledPaths: ['/token'],
    trustedOrigins: (request) => (request ? trustedOrigins(request.headers, publicUrl) : []),
    database: drizzleAdapter(db, { provider: 'pg', schema }),
    // `/api/sign-up` and invite links create accounts. This library would save one before its email address is confirmed.
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: PASSWORD_LENGTH.min,
      maxPasswordLength: PASSWORD_LENGTH.max,
      revokeSessionsOnPasswordReset: true,
      onPasswordReset: async ({ user }) => {
        await endPasswordResets(db, user.id)
      },
    },
    // Only the hash of a reset link is stored, like an API key. It is always in the database, but the MCP plugin wants to read that here.
    verification: { storeIdentifier: 'hashed', storeInDatabase: true },
    user: { additionalFields: { isOperator: { type: 'boolean', input: false, defaultValue: false } } },
    advanced: {
      database: { generateId: false },
      // Browsers don't send Secure cookies over HTTP, which is how a local network first opens this
      useSecureCookies: publicUrl?.startsWith('https://') ?? false,
      // Anyone can send the default, X-Forwarded-For, and so count as somebody else in every limit
      ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] },
    },
    // The warning about the base URL is about a choice made on purpose above
    logger: { level: 'error', log: (_level, message, error) => log.error(message, { error }) },
    // Whatever goes wrong inside is answered and logged like in the rest of the API
    onAPIError: { throw: true },
    telemetry: { enabled: false },
  })
export type Auth = ReturnType<typeof createAuth>
