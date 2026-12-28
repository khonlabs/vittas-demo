import {
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  primaryKey,
  snakeCase,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'
import { session, user } from './account'
import { createdAt, id, time, updatedAt } from './columns'
import { organizationMember } from './organization'

/* AI apps that people connect over MCP. Every table but the last follows the shape that the OAuth plugins of Better Auth require. */

type Json = Record<string, unknown>

/** Keys that sign access tokens. The private half is encrypted with VITTAS_SECRET. */
export const jwks = snakeCase.table('jwks', {
  id: id(),
  publicKey: text().notNull(),
  privateKey: text().notNull(),
  alg: text(),
  crv: text(),
  createdAt: createdAt(),
  expiresAt: time(),
})

/** An app that asked to connect. Registering gives it access to nothing until a user allows it. */
export const oauthClient = snakeCase.table(
  'oauth_client',
  {
    id: id(),
    clientId: text().notNull().unique(),
    clientSecret: text(),
    /** Set when the app is described by a document at the URL in `clientId`, instead of having registered itself */
    clientDiscoveryId: text(),
    disabled: boolean().default(false),
    skipConsent: boolean(),
    enableEndSession: boolean(),
    subjectType: text(),
    scopes: text().array(),
    clientCredentialsScopes: text().array().default([]),
    userId: uuid().references(() => user.id, { onDelete: 'cascade' }),
    name: text(),
    uri: text(),
    icon: text(),
    contacts: text().array(),
    tos: text(),
    policy: text(),
    softwareId: text(),
    softwareVersion: text(),
    softwareStatement: text(),
    redirectUris: text().array().notNull(),
    postLogoutRedirectUris: text().array(),
    backchannelLogoutUri: text(),
    backchannelLogoutSessionRequired: boolean(),
    tokenEndpointAuthMethod: text(),
    applicationType: text(),
    jwks: text(),
    jwksUri: text(),
    grantTypes: text().array(),
    responseTypes: text().array(),
    requirePKCE: boolean('require_pkce'),
    dpopBoundAccessTokens: boolean().default(false),
    referenceId: text(),
    metadata: jsonb().$type<Json>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index().on(table.userId)],
)

const clientId = () =>
  text()
    .notNull()
    .references(() => oauthClient.clientId, { onDelete: 'cascade' })

/** What a token can be used for. Vittas has one, its MCP address. */
export const oauthResource = snakeCase.table('oauth_resource', {
  id: id(),
  identifier: text().notNull().unique(),
  name: text().notNull(),
  accessTokenTtl: integer(),
  refreshTokenTtl: integer(),
  signingAlgorithm: text(),
  signingKeyId: text(),
  allowedScopes: text().array(),
  customClaims: jsonb().$type<Json>(),
  dpopBoundAccessTokensRequired: boolean().default(false),
  disabled: boolean().default(false),
  policyVersion: integer().default(1),
  metadata: jsonb().$type<Json>(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

export const oauthClientResource = snakeCase.table(
  'oauth_client_resource',
  {
    id: id(),
    clientId: clientId(),
    resourceId: text()
      .notNull()
      .references(() => oauthResource.identifier, { onDelete: 'cascade' }),
    metadata: jsonb().$type<Json>(),
    createdAt: createdAt(),
  },
  (table) => [unique().on(table.clientId, table.resourceId), index().on(table.resourceId)],
)

/** One row per user and app that they allowed. The MCP server checks it on every request, so deleting it disconnects the app at once. */
export const oauthConsent = snakeCase.table(
  'oauth_consent',
  {
    id: id(),
    clientId: clientId(),
    userId: uuid().references(() => user.id, { onDelete: 'cascade' }),
    referenceId: text(),
    resources: text().array(),
    requestedUserInfoClaims: text().array(),
    scopes: text().array().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [unique().on(table.userId, table.clientId), index().on(table.clientId)],
)

/** Only the hash of a token is stored, like an API key */
export const oauthRefreshToken = snakeCase.table(
  'oauth_refresh_token',
  {
    id: id(),
    token: text().notNull().unique(),
    clientId: clientId(),
    sessionId: uuid().references(() => session.id, { onDelete: 'set null' }),
    userId: uuid()
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    referenceId: text(),
    authorizationCodeId: text(),
    resources: text().array(),
    requestedUserInfoClaims: text().array(),
    scopes: text().array().notNull(),
    confirmation: jsonb().$type<Json>(),
    authTime: time(),
    revoked: time(),
    rotatedAt: time(),
    rotationReplayResponse: text(),
    rotationReplayExpiresAt: time(),
    expiresAt: time().notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index().on(table.clientId),
    index().on(table.sessionId),
    index().on(table.userId),
    index().on(table.authorizationCodeId),
  ],
)

/** Access tokens that are not signed JWTs. The MCP server only takes JWTs, so this stays empty unless an app asks for a token without naming the MCP address. */
export const oauthAccessToken = snakeCase.table(
  'oauth_access_token',
  {
    id: id(),
    token: text().notNull().unique(),
    clientId: clientId(),
    sessionId: uuid().references(() => session.id, { onDelete: 'set null' }),
    userId: uuid().references(() => user.id, { onDelete: 'cascade' }),
    refreshId: uuid().references(() => oauthRefreshToken.id, { onDelete: 'cascade' }),
    referenceId: text(),
    authorizationCodeId: text(),
    resources: text().array(),
    requestedUserInfoClaims: text().array(),
    scopes: text().array().notNull(),
    confirmation: jsonb().$type<Json>(),
    revoked: time(),
    expiresAt: time().notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index().on(table.clientId),
    index().on(table.sessionId),
    index().on(table.userId),
    index().on(table.refreshId),
    index().on(table.authorizationCodeId),
  ],
)

/** Signed proofs of apps that were already used, so nobody can use one again. The app chooses the id. */
export const oauthClientAssertion = snakeCase.table('oauth_client_assertion', {
  id: text().primaryKey(),
  expiresAt: time().notNull(),
})

/**
 * The organizations that a user lets an assistant read.
 * It points to the membership, so an assistant loses an organization together with its user, and doesn't get it back when they join again.
 */
export const assistantOrganization = snakeCase.table(
  'assistant_organization',
  {
    consentId: uuid()
      .notNull()
      .references(() => oauthConsent.id, { onDelete: 'cascade' }),
    organizationId: uuid().notNull(),
    userId: uuid().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.consentId, table.organizationId] }),
    foreignKey({
      columns: [table.organizationId, table.userId],
      foreignColumns: [organizationMember.organizationId, organizationMember.userId],
    }).onDelete('cascade'),
    index().on(table.organizationId, table.userId),
  ],
)
