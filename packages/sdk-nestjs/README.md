# @vittas/nestjs

Sends every step of a [NestJS](https://nestjs.com) 11 or 12 app to Vittas: middleware, guards, interceptors, pipes, exception filters, controllers, providers, database queries and outgoing requests. Also sends its logs and metrics. Works with Express and Fastify, on Bun and on Node.js 22.15 or later. Requests that the app makes with `fetch` need Bun 1.5 or later.

```ts
import { Module } from '@nestjs/common'
import { VittasModule } from '@vittas/nestjs'

@Module({
  imports: [VittasModule.forRoot()],
})
export class AppModule {}
```

`forRoot()` reads the address and API key from the `.env` you copied from the Connect page, so there is nothing else to fill in. If `ConfigModule` loads your `.env`, put `ConfigModule` first.

Your code needs no changes. This also works for objects of a class from `useFactory` and `useValue`, and for methods written as `send = async () => {}` in a class.

The functions of a plain object, such as `useValue: { send: async () => {} }`, stay as they are, because your app may use them elsewhere too. To see them as steps, use `useValue: traceService({ send: async () => {} }, 'mailer')`.

Your app answers the same with and without the SDK. When Vittas can't be reached, your app does not wait for it, neither while it runs nor when it stops.

## More than HTTP

| What | What you see |
| --- | --- |
| GraphQL | Every operation is its own route, such as `QUERY Feed`, with a step for each resolver |
| WebSocket gateways | A trace for every message, with its guards and pipes |
| Microservices and gRPC | A trace for every message, and one for a whole stream. It continues the trace of the service that sent it, from NestJS 12.0.4 |
| BullMQ, Bull, `@Cron`, `@Interval`, `@Timeout`, `@OnEvent` and CQRS | A trace for every job, or a step when it runs inside a request. A job from a queue continues the trace of the request that added it |

A request that adds a job does not get slower or fail because of the job. Its time and errors count for the job alone.

When `ValidationPipe` rejects a request, the pipe says which fields were wrong and which rules they broke, such as `body.amount: isInt`. What the caller sent never leaves the app.

## With your own OpenTelemetry or Sentry

Both keep working as before. The SDK runs beside them, sends only to Vittas, and adds nothing to what they send. When both send a `traceparent` to another service, yours is the one that arrives.

Without a setup of your own, libraries that use OpenTelemetry send to Vittas, and so do spans that you make yourself.

## Logs

What your app writes with the logger of NestJS, `console` and [pino](https://getpino.io) 9.10 or later shows up in Vittas, at the step of the request that wrote it. Your terminal looks the same as before.

Other loggers need their own OpenTelemetry transport, such as `@opentelemetry/winston-transport` for winston. It sends through this SDK, without an address or a key.

To send no logs, use `VittasModule.forRoot({ logs: false })` or set `OTEL_LOGS_EXPORTER=none`.

## Metrics

The memory, processor use and event loop delay of your app are sent every 30 seconds. Add your own numbers to them:

```ts
import { counter, gauge, histogram } from '@vittas/nestjs'

const ordersCreated = counter('orders.created', { description: 'Orders that were paid' })
const emailDuration = histogram('email.duration', { unit: 'ms' })
gauge('queue.length', () => queue.length)

ordersCreated.add(1, { plan: 'pro' })
emailDuration.record(84)
```

What you send with a number, such as `plan`, splits it into one line for each value. Use only what has a few possible values, never the ID of a user or an order.

To send no metrics, use `VittasModule.forRoot({ metrics: false })` or set `OTEL_METRICS_EXPORTER=none`.

## The version of your app

Vittas compares requests before and after each deploy, so it has to know when the code is new. The SDK finds out by itself:

- On Coolify, Railway, Render and Heroku, and in an app that runs from a git checkout, the version is the commit
- Anywhere else it is an ID made from the files of your app, such as `build a1b2c3d`. It changes with your JavaScript, TypeScript, `package.json` or lockfile. A deploy that only changes something else, such as `.env`, does not count as a new version

This works in a container or with `NODE_ENV=production`, so what you change on your own machine is not a deploy. To name a version yourself, set `OTEL_RESOURCE_ATTRIBUTES=service.version=...` with every deploy.

## Databases it sees by itself

`Bun.sql`, `Bun.redis`, `pg`, `postgres` 4, `mysql2` 3.20, `ioredis` 5.11 and `redis` 5.12 or later, plus ORMs built on them such as Drizzle and TypeORM. Time in other databases shows up in the provider that calls them.

With Prisma 7 you see the queries of its driver adapter, such as `@prisma/adapter-pg`.

## Errors that show your own code

A bundler puts your code into one file and can give its functions new names, and both change with a deploy. The SDK reads the source maps next to the built files, so an error shows the file, line and function that you wrote, and stays the same issue after the next deploy. The maps never leave your server.

| Build | What turns them on |
| --- | --- |
| `nest build`, also with SWC | Nothing is needed. With `sourceMap` in `tsconfig.json`, which a new project has, lines are right too |
| `nest build --webpack`, and a monorepo, where Nest uses webpack by itself | `module.exports = { devtool: 'source-map' }` in `webpack.config.js` |
| `bun build` | `--sourcemap=linked`, and `--keep-names` next to `--minify` |

Put the `.map` files next to the `.js` files on your server. Maps inside the `.js` files and those above 32 MB are not read. Without a bundler everything works as it is.

`node --enable-source-maps` is not needed. With a minified build, leave it out, because it keeps the SDK from finding the names of your classes.

## When your app crashes

An error that nothing catches is sent before the process ends, with the last logs and steps. Your app still ends the way it does without the SDK. So is an error that keeps the app from starting, as long as `VittasModule.forRoot()` is the first of the `imports`.

Errors also say on which machine they happened, on which version of Node.js or Bun, and how long the app had been running.

## Data it never collects

Bodies, headers, query strings, values in SQL and Redis keys never leave the app, unless your app writes them to its log.

A log is sent the way your app wrote it. Values that are named like a password, token, cookie or key are replaced with `[Redacted]`, but the SDK cannot recognize other private data. An email address in an error, or in a line at level `error` and above, is always a `?`, also one that you wrote yourself, such as `Contact ?`, because the SDK cannot tell it from one of a customer.
