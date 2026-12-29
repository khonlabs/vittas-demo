import { type NpmAdapter, sdkFile } from '@vittas/semantics'
import type { GuideStep } from './step'

const CODE: Record<NpmAdapter, GuideStep> = {
  elysia: {
    title: 'Add this before your first route',
    note: 'For Elysia v1. To see the time spent in each service, also call traceService(OrderService).',
    snippets: [
      {
        title: 'src/index.ts',
        code: `import { vittas } from '@vittas/elysia'
import { Elysia } from 'elysia'

const app = new Elysia().use(vittas())`,
      },
    ],
  },
  nestjs: {
    title: 'Add this to your root module',
    note: 'For NestJS 11 and later. Your controllers and providers stay as they are.',
    snippets: [
      {
        title: 'src/app.module.ts',
        code: `import { Module } from '@nestjs/common'
import { VittasModule } from '@vittas/nestjs'

@Module({
  imports: [VittasModule.forRoot()],
})
export class AppModule {}`,
      },
    ],
  },
  hono: {
    title: 'Wrap your app where you create it',
    note: 'For Hono 4 and 5. To see the time spent in each service, also call traceService(OrderService).',
    snippets: [
      {
        title: 'src/index.ts',
        code: `import { vittas } from '@vittas/hono'
import { Hono } from 'hono'

const app = vittas(new Hono())`,
      },
    ],
  },
  express: {
    title: 'Wrap your app where you create it',
    note: 'For Express 4.17 and later. To see the time spent in each service, also call traceService(OrderService).',
    snippets: [
      {
        title: 'src/index.ts',
        code: `import { vittas } from '@vittas/express'
import express from 'express'

const app = vittas(express())`,
      },
    ],
  },
  fastify: {
    title: 'Wrap your app before your first hook, plugin or route',
    note: 'For Fastify 5. To see the time spent in each service, also call traceService(OrderService).',
    snippets: [
      {
        title: 'src/index.ts',
        code: `import { vittas } from '@vittas/fastify'
import fastify from 'fastify'

const app = vittas(fastify())`,
      },
    ],
  },
  koa: {
    title: 'Wrap your app where you create it',
    note: 'For Koa 2.13 and later. To see the time spent in each service, also call traceService(OrderService).',
    snippets: [
      {
        title: 'src/index.ts',
        code: `import { vittas } from '@vittas/koa'
import Koa from 'koa'

const app = vittas(new Koa())`,
      },
    ],
  },
  nextjs: {
    title: 'Create this file next to your app folder',
    note: 'For Next.js 15 and 16. When app is inside src, this file goes into src too. On Next.js 15, also set experimental.serverSourceMaps to true in next.config.ts, so errors point to your own files.',
    snippets: [
      {
        title: 'instrumentation.ts',
        code: `import { vittas } from '@vittas/nextjs'

export const { register, onRequestError } = vittas()`,
      },
    ],
  },
  'tanstack-start': {
    title: 'Create this file, or wrap the entry in the one you have',
    note: 'For TanStack Start 1.169 and later with React. To see the time spent in each service, also call traceService(OrderService).',
    snippets: [
      {
        title: 'src/server.ts',
        code: `import handler from '@tanstack/react-start/server-entry'
import { vittas } from '@vittas/tanstack-start'

export default vittas(handler)`,
      },
      {
        title: 'vite.config.ts, so errors show your source files',
        code: `export default defineConfig({
  plugins: [
    tanstackStart(),
    // Only if you use Nitro. It also has to leave pg as it is.
    nitro({ sourcemap: true, traceDeps: ['pg'] }),
    viteReact(),
  ],
  environments: { ssr: { build: { sourcemap: true } } },
})`,
      },
    ],
  },
}

const READS_ENV_BY_ITSELF: ReadonlySet<NpmAdapter> = new Set(['nextjs'])

/** The receiver hands out the SDK itself, so no account or registry is needed. */
export const npmGuide = (adapter: NpmAdapter, endpoint: string): GuideStep[] => [
  {
    title: 'Install the SDK',
    note: READS_ENV_BY_ITSELF.has(adapter)
      ? 'On Node.js, use npm install.'
      : 'On Node.js, use npm install and start your app with node --env-file=.env.',
    snippets: [{ title: 'Terminal', code: `bun add ${endpoint}/sdk/${sdkFile(adapter)}` }],
  },
  CODE[adapter],
]
