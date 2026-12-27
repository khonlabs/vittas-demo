import { isLoopback } from '@vitthas/core/link'
import { type Adapter, sdkFile } from '@vitthas/semantics'

/** Stands in for the real key when it can't be shown, because a key is only visible once. */
export const KEY_PLACEHOLDER = 'vt_YOUR_API_KEY'

export type Setup = Adapter | 'standard'

type Connection = { endpoint: string; apiKey?: string }

const EVERY_DEPLOY = `
# Change this with every deploy, so you can tell which version a problem started in
OTEL_RESOURCE_ATTRIBUTES=service.version=1.0.0`

/** The Vitthas SDK finds the version by itself, and one that nobody changes would hide it. */
const OWN_VERSION = `
# New code shows up as a deploy by itself, in a container or with NODE_ENV=production.
# To name a version yourself, set this with every deploy
# OTEL_RESOURCE_ATTRIBUTES=service.version=1.0.0`

/** Standard OpenTelemetry variables. They work with the Vitthas SDK and with the SDK of any language. */
export const envFile = (setup: Setup, { endpoint, apiKey = KEY_PLACEHOLDER }: Connection) =>
  `OTEL_SERVICE_NAME=my-api
OTEL_EXPORTER_OTLP_ENDPOINT=${endpoint}
OTEL_EXPORTER_OTLP_HEADERS=x-vitthas-key=${apiKey}
${setup === 'standard' ? EVERY_DEPLOY : OWN_VERSION}`

/** Sends an empty batch, so the address and key can be checked without putting fake data in the project. */
export const testCommand = ({ endpoint, apiKey = KEY_PLACEHOLDER }: Connection) =>
  `curl -i ${endpoint}/v1/traces -H "x-vitthas-key: ${apiKey}" -H "content-type: application/json" -d "{}"`

/** An address that an app in Docker can't reach. */
export const isLocal = (endpoint: string) => isLoopback(new URL(endpoint).hostname)

type Guide = { title: string; note: string; file: string; code: string }

const GUIDES: Record<Adapter, Guide> = {
  elysia: {
    title: 'Add this before your first route',
    note: 'For Elysia v1. To see the time spent in each service, also call traceService(OrderService).',
    file: 'src/index.ts',
    code: `import { vitthas } from '@vitthas/elysia'
import { Elysia } from 'elysia'

const app = new Elysia().use(vitthas())`,
  },
  nestjs: {
    title: 'Add this to your root module',
    note: 'For NestJS 11 and later. Your controllers and providers stay as they are.',
    file: 'src/app.module.ts',
    code: `import { Module } from '@nestjs/common'
import { VitthasModule } from '@vitthas/nestjs'

@Module({
  imports: [VitthasModule.forRoot()],
})
export class AppModule {}`,
  },
  hono: {
    title: 'Wrap your app where you create it',
    note: 'For Hono 4 and 5. To see the time spent in each service, also call traceService(OrderService).',
    file: 'src/index.ts',
    code: `import { vitthas } from '@vitthas/hono'
import { Hono } from 'hono'

const app = vitthas(new Hono())`,
  },
  express: {
    title: 'Wrap your app where you create it',
    note: 'For Express 4.17 and later. To see the time spent in each service, also call traceService(OrderService).',
    file: 'src/index.ts',
    code: `import { vitthas } from '@vitthas/express'
import express from 'express'

const app = vitthas(express())`,
  },
  fastify: {
    title: 'Wrap your app before your first hook, plugin or route',
    note: 'For Fastify 5. To see the time spent in each service, also call traceService(OrderService).',
    file: 'src/index.ts',
    code: `import { vitthas } from '@vitthas/fastify'
import fastify from 'fastify'

const app = vitthas(fastify())`,
  },
  koa: {
    title: 'Wrap your app where you create it',
    note: 'For Koa 2.13 and later. To see the time spent in each service, also call traceService(OrderService).',
    file: 'src/index.ts',
    code: `import { vitthas } from '@vitthas/koa'
import Koa from 'koa'

const app = vitthas(new Koa())`,
  },
}

/** The receiver hands out the SDK itself, so no account or registry is needed. */
export const adapterGuide = (adapter: Adapter, endpoint: string) => ({
  install: `bun add ${endpoint}/sdk/${sdkFile(adapter)}`,
  ...GUIDES[adapter],
})

const AUTO = '@opentelemetry/auto-instrumentations-node'

export const STANDARD_COMMANDS = `bun add @opentelemetry/api ${AUTO}
bun --preload ${AUTO}/register app.js`
