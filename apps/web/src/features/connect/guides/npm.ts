import { type NpmAdapter, sdkFile } from '@vitthas/semantics'
import type { GuideStep } from './step'

const CODE: Record<NpmAdapter, GuideStep> = {
  elysia: {
    title: 'Add this before your first route',
    note: 'For Elysia v1. To see the time spent in each service, also call traceService(OrderService).',
    snippets: [
      {
        title: 'src/index.ts',
        code: `import { vitthas } from '@vitthas/elysia'
import { Elysia } from 'elysia'

const app = new Elysia().use(vitthas())`,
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
import { VitthasModule } from '@vitthas/nestjs'

@Module({
  imports: [VitthasModule.forRoot()],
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
        code: `import { vitthas } from '@vitthas/hono'
import { Hono } from 'hono'

const app = vitthas(new Hono())`,
      },
    ],
  },
  express: {
    title: 'Wrap your app where you create it',
    note: 'For Express 4.17 and later. To see the time spent in each service, also call traceService(OrderService).',
    snippets: [
      {
        title: 'src/index.ts',
        code: `import { vitthas } from '@vitthas/express'
import express from 'express'

const app = vitthas(express())`,
      },
    ],
  },
  fastify: {
    title: 'Wrap your app before your first hook, plugin or route',
    note: 'For Fastify 5. To see the time spent in each service, also call traceService(OrderService).',
    snippets: [
      {
        title: 'src/index.ts',
        code: `import { vitthas } from '@vitthas/fastify'
import fastify from 'fastify'

const app = vitthas(fastify())`,
      },
    ],
  },
  koa: {
    title: 'Wrap your app where you create it',
    note: 'For Koa 2.13 and later. To see the time spent in each service, also call traceService(OrderService).',
    snippets: [
      {
        title: 'src/index.ts',
        code: `import { vitthas } from '@vitthas/koa'
import Koa from 'koa'

const app = vitthas(new Koa())`,
      },
    ],
  },
}

/** The receiver hands out the SDK itself, so no account or registry is needed. */
export const npmGuide = (adapter: NpmAdapter, endpoint: string): GuideStep[] => [
  {
    title: 'Install the SDK',
    note: 'On Node.js, use npm install and start your app with node --env-file=.env.',
    snippets: [{ title: 'Terminal', code: `bun add ${endpoint}/sdk/${sdkFile(adapter)}` }],
  },
  CODE[adapter],
]
